/**
 * planAssistant.ts — AI 乘車助理在「規劃」分頁用的資料與規則，純函式（瀏覽器與伺服器共用）。
 *
 * 規劃分頁的資料是一次 TDX MaaS Routing 查詢整理後的路線（JourneyPlanner 畫面上那幾條），
 * 依「怎麼接駁」分成大眾運輸／單車接駁／計程車接駁／步行幾個分頁。助理只看這次查到的路線：
 * 時間、分鐘、票價只能來自這份資料；模型回覆裡出現的 HH:MM、「N 分」、NT$ 金額都要在
 * 資料裡找得到（planGroundedFacts），否則整段不顯示。票價只有整條路線每段乘車都有價錢時才算
 * （跟畫面一樣），所以「最便宜」只比有完整票價的路線。
 *
 * 這個檔案不 import railAssistant.ts（它會 import 這裡），也不 import journeyGroups.ts
 * （伺服器端不需要），把 RouteResult 轉成這裡的資料在 planAssistantBuild.ts。
 */

export type PlanTab = 'transit' | 'bike' | 'taxi' | 'walk';

export type PlanLegKind =
  | 'walk' | 'wait' | 'bike' | 'taxi' | 'car'
  | 'hsr' | 'tra' | 'metro' | 'lrt' | 'bus' | 'ferry' | 'cable' | 'air'
  | 'other';

const LEG_KINDS: readonly PlanLegKind[] = ['walk', 'wait', 'bike', 'taxi', 'car', 'hsr', 'tra', 'metro', 'lrt', 'bus', 'ferry', 'cable', 'air', 'other'];
const RIDE_KINDS: readonly PlanLegKind[] = ['hsr', 'tra', 'metro', 'lrt', 'bus', 'ferry', 'cable', 'air'];
const TABS: readonly PlanTab[] = ['transit', 'bike', 'taxi', 'walk'];

export interface PlanAssistantLeg {
  kind: PlanLegKind;
  /** 路線或車種名稱（「板南線」「307」「自強 123」） */
  line?: string;
  from?: string;
  to?: string;
  /** 台北時間 HH:MM */
  dep?: string;
  arr?: string;
  /** 這段幾分鐘 */
  min?: number;
  /** 開往哪裡 */
  headsign?: string;
  /** 這段票價（NT$） */
  fare?: number;
}

export interface PlanAssistantRoute {
  tab: PlanTab;
  /** 在自己分頁裡的第幾條（1 起算，跟畫面順序一樣） */
  n: number;
  travelMin?: number;
  start?: string;
  end?: string;
  transfers: number;
  /** 每段乘車都有票價時的總票價；沒有就不給 */
  fare?: number;
  legs: PlanAssistantLeg[];
}

export interface PlanAssistantData {
  origin: string;
  destination: string;
  /** 查詢的時間（台北 HH:MM），路線從這時出發 */
  searchedAt?: string;
  /** 查詢時選的「最快」或「最省」 */
  preference: 'fast' | 'cheap';
  /** 畫面上打開的分頁 */
  tab?: PlanTab;
  routes: PlanAssistantRoute[];
  /** 查過了，但沒有路線 */
  noRoutes?: boolean;
}

/* ───────────────────────────── 清理 ───────────────────────────── */

const MAX_NAME = 40;
const MAX_ROUTES = 10;
const MAX_LEGS = 12;
const MAX_MIN = 24 * 60;
const MAX_FARE = 20000;

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f<>`"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function clock(value: unknown): string {
  const m = typeof value === 'string' ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim()) : null;
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
}

function wholeNumber(value: unknown, max: number): number | undefined {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max ? value as number : undefined;
}

function list(value: unknown, max: number): any[] {
  return Array.isArray(value) ? value.slice(0, max) : [];
}

function cleanLeg(raw: any): PlanAssistantLeg | null {
  if (!raw || typeof raw !== 'object') return null;
  const kind = LEG_KINDS.includes(raw.kind) ? raw.kind as PlanLegKind : 'other';
  const leg: PlanAssistantLeg = { kind };
  const line = cleanText(raw.line, MAX_NAME);
  const from = cleanText(raw.from, MAX_NAME);
  const to = cleanText(raw.to, MAX_NAME);
  const dep = clock(raw.dep);
  const arr = clock(raw.arr);
  const headsign = cleanText(raw.headsign, MAX_NAME);
  const min = wholeNumber(raw.min, MAX_MIN);
  const fare = wholeNumber(raw.fare, MAX_FARE);
  if (line) leg.line = line;
  if (from) leg.from = from;
  if (to) leg.to = to;
  if (dep) leg.dep = dep;
  if (arr) leg.arr = arr;
  if (min !== undefined && min > 0) leg.min = min;
  if (headsign) leg.headsign = headsign;
  if (fare !== undefined) leg.fare = fare;
  return leg;
}

function cleanRoute(raw: any): PlanAssistantRoute | null {
  if (!raw || typeof raw !== 'object') return null;
  const tab = TABS.includes(raw.tab) ? raw.tab as PlanTab : null;
  const n = wholeNumber(raw.n, MAX_ROUTES);
  if (!tab || !n) return null;
  const legs = list(raw.legs, MAX_LEGS).map(cleanLeg).filter((l): l is PlanAssistantLeg => l !== null);
  const route: PlanAssistantRoute = { tab, n, transfers: wholeNumber(raw.transfers, 20) ?? 0, legs };
  const travelMin = wholeNumber(raw.travelMin, MAX_MIN);
  const start = clock(raw.start);
  const end = clock(raw.end);
  const fare = wholeNumber(raw.fare, MAX_FARE);
  if (travelMin !== undefined && travelMin > 0) route.travelMin = travelMin;
  if (start) route.start = start;
  if (end) route.end = end;
  if (fare !== undefined) route.fare = fare;
  return route;
}

/** 重新驗證瀏覽器送來的規劃資料；不合格的欄位丟掉，不猜。 */
export function sanitizePlanData(raw: unknown): PlanAssistantData | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, any>;
  const origin = cleanText(r.origin, MAX_NAME);
  const destination = cleanText(r.destination, MAX_NAME);
  const routes = list(r.routes, MAX_ROUTES).map(cleanRoute).filter((x): x is PlanAssistantRoute => x !== null);
  const data: PlanAssistantData = {
    origin,
    destination,
    preference: r.preference === 'cheap' ? 'cheap' : 'fast',
    routes,
  };
  const searchedAt = clock(r.searchedAt);
  if (searchedAt) data.searchedAt = searchedAt;
  if (TABS.includes(r.tab)) data.tab = r.tab;
  if (!routes.length && r.noRoutes === true && origin && destination) data.noRoutes = true;
  return data;
}

/** 有查詢結果（有路線，或查過但沒有路線）可以回答 */
export function planHasData(data: PlanAssistantData | undefined): boolean {
  return !!data && (data.routes.length > 0 || !!data.noRoutes);
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

const isRide = (kind: PlanLegKind) => RIDE_KINDS.includes(kind);

function clockMin(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** 從 now 到 dep 幾分鐘；跨午夜往後算，早於現在超過 12 小時才算明天。過了回傳 null。 */
function minutesUntil(nowClock: string, dep: string): number | null {
  let diff = clockMin(dep) - clockMin(nowClock);
  if (diff < -12 * 60) diff += 24 * 60;
  return diff >= 0 ? diff : null;
}

function walkMinutes(route: PlanAssistantRoute): number | null {
  const walks = route.legs.filter((l) => l.kind === 'walk');
  if (!walks.length) return 0;
  if (walks.some((l) => l.min === undefined)) return null;
  return walks.reduce((sum, l) => sum + (l.min ?? 0), 0);
}

function firstRide(route: PlanAssistantRoute): PlanAssistantLeg | undefined {
  return route.legs.find((l) => isRide(l.kind));
}

/** 畫面上打開的分頁裡的路線；沒有分頁資訊就用第一個有路線的分頁 */
function tabRoutes(data: PlanAssistantData): { tab: PlanTab; routes: PlanAssistantRoute[] } | null {
  const tab = data.tab && data.routes.some((r) => r.tab === data.tab)
    ? data.tab
    : TABS.find((t) => data.routes.some((r) => r.tab === t));
  if (!tab) return null;
  return { tab, routes: data.routes.filter((r) => r.tab === tab).sort((a, b) => a.n - b.n) };
}

const KIND_WORDS: Record<'zh-TW' | 'en', Record<PlanLegKind, string>> = {
  'zh-TW': { walk: '步行', wait: '候車', bike: '自行車', taxi: '計程車', car: '開車', hsr: '高鐵', tra: '台鐵', metro: '捷運', lrt: '輕軌', bus: '公車', ferry: '渡輪', cable: '纜車', air: '飛機', other: '路段' },
  en: { walk: 'walk', wait: 'wait', bike: 'bike', taxi: 'taxi', car: 'car', hsr: 'HSR', tra: 'TRA', metro: 'metro', lrt: 'light rail', bus: 'bus', ferry: 'ferry', cable: 'cable car', air: 'flight', other: 'leg' },
};

const TAB_WORDS: Record<'zh-TW' | 'en', Record<PlanTab, string>> = {
  'zh-TW': { transit: '大眾運輸', bike: '單車接駁', taxi: '計程車接駁', walk: '步行' },
  en: { transit: 'Transit', bike: 'Bike + transit', taxi: 'Taxi + transit', walk: 'Walk' },
};

function rideName(leg: PlanAssistantLeg, lang: 'zh-TW' | 'en'): string {
  const kind = KIND_WORDS[lang][leg.kind];
  return leg.line ? `${kind} ${leg.line}` : kind;
}

function ridesText(route: PlanAssistantRoute, lang: 'zh-TW' | 'en'): string {
  return route.legs.filter((l) => isRide(l.kind)).map((l) => rideName(l, lang)).join(' › ');
}

function routeLabel(route: PlanAssistantRoute, lang: 'zh-TW' | 'en'): string {
  return lang === 'zh-TW'
    ? `「${TAB_WORDS[lang][route.tab]}」第 ${route.n} 條`
    : `${TAB_WORDS[lang][route.tab]} route ${route.n}`;
}

function span(route: PlanAssistantRoute): string {
  return route.start && route.end ? `${route.start}–${route.end}` : route.start || route.end || '';
}

/* ─────────────────────────── 規則直接回答 ─────────────────────────── */

type PlanIntent = 'fastest' | 'cheapest' | 'leave' | 'duration' | 'fare' | 'transfers' | 'walk';

const PLAN_INTENTS: Array<[PlanIntent, RegExp]> = [
  ['fastest', /最快|最省時|最短時間|fastest|quickest/i],
  ['cheapest', /最便宜|最省錢|最划算|cheapest|least expensive/i],
  ['leave', /什麼時候(出發|出門|要走)|幾點(出發|出門|要走)|多久(後)?(要)?(出發|出門|發車)|幾分(鐘)?後(出發|發車)|下一班|when (should|do) i (leave|go)|next departure|when does it leave/i],
  ['duration', /要多久|多久(才)?(會)?到|坐多久|搭多久|花多久|車程|how long|travel time/i],
  ['fare', /票價|多少錢|車資|幾塊|要錢|fare|how much|price|cost/i],
  ['transfers', /轉(乘|車)幾次|幾次轉|最少轉(乘|車)|不用轉(乘|車)|transfers?\b|fewest changes/i],
  ['walk', /走(路)?多久|走多遠|走幾分|步行(多久|幾分)|walk(ing)?\b/i],
];

export function detectPlanIntent(message: string): PlanIntent | null {
  const text = message.trim();
  if (!text || text.length > 40) return null;
  let hits = PLAN_INTENTS.filter(([, re]) => re.test(text)).map(([k]) => k);
  // 「最便宜要多少錢」「最快要多久」：最高級那個問題才是重點
  if (hits.includes('cheapest')) hits = hits.filter((k) => k !== 'fare');
  if (hits.includes('fastest')) hits = hits.filter((k) => k !== 'duration');
  if (hits.includes('walk')) hits = hits.filter((k) => k !== 'duration');
  return hits.length === 1 ? hits[0] : null;
}

const PLAN_COPY = {
  'zh-TW': {
    outside: '我是本站的乘車小幫手，這裡只回答搭車相關的問題，以及你在「規劃」查到的路線。這個問題我沒辦法幫忙，要不要問問哪條路線最快？',
    unclear: '我可以用你在「規劃」查到的路線回答問題，例如「哪條最快？」「最便宜的是哪條？」「什麼時候要出發？」「要轉乘幾次？」，也可以說明怎麼搭車、本站怎麼用。',
    needSearch: '我需要先有路線才能回答。請在上方選好起點和終點並按「規劃路線」，再來問我。',
    noTrains: '這次查詢沒有找到路線，所以我沒有時間或票價可以參考。可以換個起訖點，或改選「最快」「最省」再查一次。',
    unavailable: 'AI 回答目前暫停，這類問題我先答不了。哪條最快、最便宜、什麼時候出發、要轉乘幾次這類問題仍然可以問。',
  },
  en: {
    outside: "I'm this site's riding helper. Here I only answer questions about getting around, and about the routes you planned on this tab, so I can't help with that one. Want to ask which route is fastest?",
    unclear: 'I can answer from the routes you planned, for example "Which route is fastest?", "Which is cheapest?", "When should I leave?" or "How many transfers?". I can also explain how to ride and use this site.',
    needSearch: 'I need a planned route before I can answer. Choose a start and an end above and tap Plan route, then ask me.',
    noTrains: "This search found no routes, so I have no times or fares to go on. Try other places, or search again with Fastest or Cheapest.",
    unavailable: "AI answers are paused right now, so I can't answer that one. You can still ask which route is fastest or cheapest, when to leave, or how many transfers.",
  },
} as const;

export function planCopy(lang: 'zh-TW' | 'en') {
  return PLAN_COPY[lang] ?? PLAN_COPY['zh-TW'];
}

/**
 * 能直接用畫面上的路線回答就回答；不能回傳 null 交給模型。
 * 「這條路線」指畫面上打開的分頁裡的第 1 條（畫面最上面那條）。nowClock 是台北 HH:MM。
 */
export function answerPlanLocally(message: string, data: PlanAssistantData | undefined, lang: 'zh-TW' | 'en', nowClock: string): string | null {
  const intent = detectPlanIntent(message);
  if (!intent) return null;
  const zh = lang === 'zh-TW';
  const copy = planCopy(lang);
  if (!data || !planHasData(data)) return copy.needSearch;
  const shown = tabRoutes(data);
  if (!shown) return copy.noTrains;
  const { tab, routes } = shown;
  const tabName = TAB_WORDS[lang][tab];
  const first = routes[0];
  const describe = (r: PlanAssistantRoute) => {
    const parts: string[] = [];
    if (r.travelMin !== undefined) parts.push(zh ? `約 ${r.travelMin} 分鐘` : `about ${r.travelMin} min`);
    const s = span(r);
    if (s) parts.push(zh ? `（${s}）` : `(${s})`);
    const rides = ridesText(r, lang);
    const transfers = zh
      ? (r.transfers > 0 ? `轉乘 ${r.transfers} 次` : '不用轉乘')
      : (r.transfers > 0 ? `${r.transfers} transfer${r.transfers === 1 ? '' : 's'}` : 'no transfers');
    return zh
      ? `${parts.join('')}，${transfers}${rides ? `，搭 ${rides}` : ''}`
      : `${parts.join(' ')}, ${transfers}${rides ? `, taking ${rides}` : ''}`;
  };

  switch (intent) {
    case 'fastest': {
      const timed = routes.filter((r) => r.travelMin !== undefined);
      if (!timed.length) {
        return zh ? `「${tabName}」分頁的路線沒有提供時間，我沒辦法比較哪條最快。` : `The routes on the ${tabName} tab have no travel times, so I can't tell which is fastest.`;
      }
      const best = timed.reduce((a, b) => (b.travelMin! < a.travelMin! ? b : a));
      let text = zh ? `${routeLabel(best, lang)}最快：${describe(best)}。` : `${routeLabel(best, lang)} is fastest: ${describe(best)}.`;
      const other = data.routes.filter((r) => r.tab !== tab && r.travelMin !== undefined && r.travelMin < best.travelMin!);
      if (other.length) {
        const o = other.reduce((a, b) => (b.travelMin! < a.travelMin! ? b : a));
        text += zh
          ? `另外「${TAB_WORDS[lang][o.tab]}」分頁有更快的，約 ${o.travelMin} 分鐘。`
          : ` The ${TAB_WORDS[lang][o.tab]} tab has a faster one, about ${o.travelMin} min.`;
      }
      return text;
    }
    case 'cheapest': {
      const priced = routes.filter((r) => r.fare !== undefined);
      if (!priced.length) {
        return zh
          ? `「${tabName}」分頁的路線都沒有完整票價（有一段沒有票價資料），所以我沒辦法比較哪條最便宜。`
          : `None of the routes on the ${tabName} tab has a complete fare (some legs have no price), so I can't tell which is cheapest.`;
      }
      const best = priced.reduce((a, b) => (b.fare! < a.fare! ? b : a));
      const missing = routes.length - priced.length;
      let text = zh ? `${routeLabel(best, lang)}最便宜：NT$${best.fare}，${describe(best)}。` : `${routeLabel(best, lang)} is cheapest: NT$${best.fare}, ${describe(best)}.`;
      if (missing > 0) {
        text += zh ? `另外 ${missing} 條沒有完整票價，沒有算進來。` : ` ${missing} other route${missing === 1 ? ' has' : 's have'} no complete fare and ${missing === 1 ? 'is' : 'are'} not compared.`;
      }
      if (tab === 'taxi' || tab === 'bike') {
        text += zh ? '票價只算搭車的部分，不含計程車或單車的費用。' : ' Fares cover the rides only, not the taxi or bike.';
      }
      return text;
    }
    case 'leave': {
      const ride = firstRide(first);
      if (!ride) {
        return zh
          ? `${routeLabel(first, lang)}不用搭車${first.travelMin !== undefined ? `，約 ${first.travelMin} 分鐘` : ''}，隨時可以出發。`
          : `${routeLabel(first, lang)} has no ride${first.travelMin !== undefined ? ` and takes about ${first.travelMin} min` : ''}, so you can leave any time.`;
      }
      const name = rideName(ride, lang);
      const at = ride.from ? (zh ? `從${ride.from}` : ` from ${ride.from}`) : '';
      if (!ride.dep) {
        return zh
          ? `${routeLabel(first, lang)}要${at}搭 ${name}，資料沒有給發車時間。`
          : `${routeLabel(first, lang)} boards ${name}${at}; the data has no departure time.`;
      }
      const n = minutesUntil(nowClock, ride.dep);
      if (n === null) {
        return zh
          ? `${routeLabel(first, lang)}的 ${name} 表定 ${ride.dep}${at}發車，已經過了，建議重新規劃一次。`
          : `${routeLabel(first, lang)}'s ${name} was due to leave${at} at ${ride.dep}, which has passed. Plan the route again for new times.`;
      }
      const walk = first.legs.slice(0, first.legs.indexOf(ride)).filter((l) => l.kind === 'walk');
      const walkMin = walk.length && walk.every((l) => l.min !== undefined) ? walk.reduce((s, l) => s + (l.min ?? 0), 0) : null;
      const walkNote = walkMin ? (zh ? `出發前要先走約 ${walkMin} 分鐘到站。` : ` You walk about ${walkMin} min to get there first.`) : '';
      return zh
        ? `${routeLabel(first, lang)}：${n === 0 ? '即將' : `約 ${n} 分鐘後`}${at}搭 ${name}（表定 ${ride.dep}）。${walkNote}`
        : `${routeLabel(first, lang)}: ${name} leaves${at} ${n === 0 ? 'now' : `in about ${n} min`} (scheduled ${ride.dep}).${walkNote}`;
    }
    case 'duration':
      if (first.travelMin === undefined) {
        return zh ? `${routeLabel(first, lang)}沒有提供時間。` : `${routeLabel(first, lang)} has no travel time.`;
      }
      return zh ? `${routeLabel(first, lang)}${describe(first)}。` : `${routeLabel(first, lang)} takes ${describe(first)}.`;
    case 'fare': {
      if (first.fare === undefined) {
        return zh
          ? `${routeLabel(first, lang)}沒有完整票價資料（有一段沒有票價），我沒辦法給總價。`
          : `${routeLabel(first, lang)} has no complete fare (some legs have no price), so I can't give a total.`;
      }
      const extra = tab === 'taxi' || tab === 'bike'
        ? (zh ? '只算搭車的部分，不含計程車或單車的費用。' : ' That covers the rides only, not the taxi or bike.')
        : '';
      return zh ? `${routeLabel(first, lang)}的票價是 NT$${first.fare}。${extra}` : `${routeLabel(first, lang)} costs NT$${first.fare}.${extra}`;
    }
    case 'transfers': {
      const best = routes.reduce((a, b) => (b.transfers < a.transfers ? b : a));
      return zh ? `轉乘最少的是${routeLabel(best, lang)}：${describe(best)}。` : `${routeLabel(best, lang)} has the fewest transfers: ${describe(best)}.`;
    }
    case 'walk': {
      const w = walkMinutes(first);
      if (w === null) return zh ? `${routeLabel(first, lang)}有步行，但資料沒有給時間。` : `${routeLabel(first, lang)} includes walking, but the data has no walking time.`;
      if (w === 0) return zh ? `${routeLabel(first, lang)}不用步行。` : `${routeLabel(first, lang)} has no walking.`;
      return zh ? `${routeLabel(first, lang)}步行合計約 ${w} 分鐘。` : `${routeLabel(first, lang)} has about ${w} min of walking in total.`;
    }
  }
  return null;
}

/* ───────────────────────────── 模型 ───────────────────────────── */

/** 系統提示裡的資料區塊（英文標籤，地名照原文）。 */
export function planDataBlock(data: PlanAssistantData | undefined, nowClock: string): string {
  if (!data || !planHasData(data)) {
    return 'Tab: trip planner\nNo route has been planned yet, so there are no times or fares.';
  }
  const lines: string[] = [
    'Tab: trip planner (door-to-door routes from one TDX MaaS Routing search)',
    `Trip: ${data.origin || '?'} → ${data.destination || '?'}${data.searchedAt ? `, searched at ${data.searchedAt} for leaving now` : ''}, sorted for ${data.preference === 'cheap' ? 'cheapest' : 'fastest'}`,
  ];
  if (data.noRoutes) {
    lines.push('No route was found.');
    return lines.join('\n');
  }
  lines.push('Routes are grouped in tabs by how you reach the rides: Transit (walking only), Bike + transit, Taxi + transit, Walk. A fare is given only when every ride leg is priced; it never includes taxi or bike costs. Times are scheduled, not live.');
  if (data.tab) lines.push(`Tab open on screen: ${TAB_WORDS.en[data.tab]}`);
  for (const r of [...data.routes].sort((a, b) => TABS.indexOf(a.tab) - TABS.indexOf(b.tab) || a.n - b.n)) {
    const parts = [`${TAB_WORDS.en[r.tab]} route ${r.n}`];
    if (r.travelMin !== undefined) parts.push(`${r.travelMin} min`);
    const s = span(r);
    if (s) parts.push(s);
    parts.push(`${r.transfers} transfer${r.transfers === 1 ? '' : 's'}`);
    parts.push(r.fare !== undefined ? `fare NT$${r.fare}` : 'fare: not complete in the data');
    const ride = firstRide(r);
    if (ride?.dep) {
      const n = minutesUntil(nowClock, ride.dep);
      parts.push(n === null ? `first ride left at ${ride.dep} (already gone)` : `first ride leaves in ${n} min`);
    }
    lines.push(parts.join(' | '));
    for (const l of r.legs) {
      if (l.kind === 'wait') continue;
      const p = [`  - ${KIND_WORDS.en[l.kind]}${l.line ? ` ${l.line}` : ''}`];
      if (l.from || l.to) p.push(`${l.from ?? '?'} → ${l.to ?? '?'}`);
      if (l.headsign) p.push(`toward ${l.headsign}`);
      if (l.dep || l.arr) p.push(`${l.dep ?? '?'}-${l.arr ?? '?'}`);
      if (l.min !== undefined) p.push(`${l.min} min`);
      if (l.fare !== undefined) p.push(`NT$${l.fare}`);
      lines.push(p.join(' | '));
    }
  }
  return lines.join('\n');
}

/** 回覆裡可以出現的時間、分鐘數、金額、車次（都來自畫面上的路線）。 */
export function planGroundedFacts(data: PlanAssistantData | undefined, nowClock: string): {
  times: Set<string>; minutes: Set<number>; fares: Set<number>; trainNos: Set<string>;
} {
  const times = new Set<string>();
  const minutes = new Set<number>();
  const fares = new Set<number>();
  const trainNos = new Set<string>();
  const addMinutes = (m: number | null | undefined) => {
    if (m === null || m === undefined) return;
    // 問和答之間時間會走，前後差一分鐘都算；「1 小時 5 分」的 5 也算
    for (const v of [m - 1, m, m + 1]) {
      if (v < 0) continue;
      minutes.add(v);
      if (v >= 60) minutes.add(v % 60);
    }
  };
  if (!data) return { times, minutes, fares, trainNos };
  if (data.searchedAt) times.add(data.searchedAt);
  for (const r of data.routes) {
    if (r.start) times.add(r.start);
    if (r.end) times.add(r.end);
    addMinutes(r.travelMin);
    addMinutes(walkMinutes(r));
    if (r.fare !== undefined) fares.add(r.fare);
    for (const l of r.legs) {
      if (l.dep) {
        times.add(l.dep);
        if (isRide(l.kind)) addMinutes(minutesUntil(nowClock, l.dep));
      }
      if (l.arr) times.add(l.arr);
      addMinutes(l.min);
      if (l.fare !== undefined) fares.add(l.fare);
      for (const m of (l.line ?? '').matchAll(/(?<!\d)(\d{2,4})(?!\d)/g)) trainNos.add(m[1].replace(/^0+/, ''));
    }
  }
  // 「比第 2 條快 5 分鐘」「省 15 元」：路線之間的差也算有依據
  const timed = data.routes.map((r) => r.travelMin).filter((m): m is number => m !== undefined);
  const priced = data.routes.map((r) => r.fare).filter((f): f is number => f !== undefined);
  for (const a of timed) for (const b of timed) if (a > b) addMinutes(a - b);
  for (const a of priced) for (const b of priced) if (a > b) fares.add(a - b);
  return { times, minutes, fares, trainNos };
}
