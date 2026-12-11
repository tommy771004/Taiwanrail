/**
 * metroAssistant.ts — AI 乘車助理在「捷運」分頁用的資料與規則，純函式（瀏覽器與伺服器共用）。
 *
 * 捷運分頁有兩種畫面，助理只看畫面上正在顯示的那一種：
 * - 到站看板（board）：目前車站每條線、每個方向接下來幾班車（即時＝TDX LiveBoard 的分鐘數，
 *   表定＝靜態時刻表），月台、今天的首末班、歷史擁擠度。
 * - 站到站（od）：起訖站、票價、車程、轉乘、查詢之後的表定班次。
 *
 * 邊界跟台鐵／高鐵一樣：時間、分鐘、票價只能來自這份資料；模型回覆裡出現的 HH:MM、
 * 「N 分」、NT$ 金額都要在資料裡找得到（findUngroundedMetroFacts），否則整段不顯示。
 * 這個檔案不 import railAssistant.ts（它會 import 這裡），需要的小工具自己帶。
 */

export interface MetroAssistantTrain {
  /** 幾分鐘後到站（0 = 進站中） */
  minutes: number;
  /** true = TDX 即時；false = 表定 */
  live: boolean;
  /** 表定發車 HH:MM（即時車沒有） */
  time?: string;
}

export interface MetroAssistantDirection {
  /** 「往 淡水」「往 迴龍／蘆洲」 */
  heading: string;
  platform?: string;
  /** 這個方向沒有車再往前開（終點站） */
  lineEnd?: boolean;
  /** 時刻表裡這個方向從這站沒有車 */
  noService?: boolean;
  trains: MetroAssistantTrain[];
  first?: string;
  last?: string;
  /** 歷史擁擠度（不是即時）：1 寬鬆 … 4 很擠，hour 是哪個小時 */
  crowd?: { level: 1 | 2 | 3 | 4; hour: number };
}

export interface MetroAssistantBoard {
  station: string;
  lines: Array<{ line: string; directions: MetroAssistantDirection[] }>;
}

export interface MetroAssistantLeg {
  line: string;
  from: string;
  to: string;
  stops: number;
  rideMin: number;
}

export interface MetroAssistantDeparture {
  /** 起站發車 HH:MM（表定） */
  dep: string;
  /** 抵達 HH:MM；有一段沒有時刻表時省略 */
  arr?: string;
  /** 第一段搭的車開往哪一站（只有站名） */
  heading?: string;
  /** 每段的上下車時間（轉乘路線才有）；heading 同樣只有站名 */
  legs?: Array<{ dep?: string; arr?: string; heading?: string; waitMin?: number }>;
}

export interface MetroAssistantTrip {
  origin: string;
  destination: string;
  fares: Array<{ label: string; price: number }>;
  /** 車程（同線：乘車時間；轉乘：含步行，不含候車） */
  travelMin?: number;
  legs: MetroAssistantLeg[];
  transfers: Array<{ station: string; walkMin?: number; sameLine?: boolean }>;
  /** 查詢之後的表定班次 */
  departures: MetroAssistantDeparture[];
  /** 有一段沒有時刻表（文湖線、台中捷運），要依現場班次 */
  untimed?: boolean;
  /** TDX 公布的班距（現在這個時段） */
  headways: Array<{ line: string; minMin: number; maxMin: number }>;
  /** 查不到路線 */
  noRoute?: boolean;
  /** 起站月台（只有一個方向時） */
  platform?: string;
}

export interface MetroAssistantData {
  /** 「台北捷運」 */
  system: string;
  mode: 'board' | 'od';
  board?: MetroAssistantBoard;
  trip?: MetroAssistantTrip;
  /** 營運公司公告的狀況（標題） */
  alerts: string[];
}

/* ───────────────────────────── 清理 ───────────────────────────── */

const MAX_NAME = 24;
const MAX_LINES = 6;
const MAX_DIRECTIONS = 4;
const MAX_BOARD_TRAINS = 4;
const MAX_DEPARTURES = 40;
const MAX_LEGS = 6;
const MAX_FARES = 8;
const MAX_ALERTS = 3;

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f<>`"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function clock(value: unknown): string {
  const m = typeof value === 'string' ? /^([01]?\d|2[0-7]):([0-5]\d)/.exec(value.trim()) : null;
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
}

function wholeMinutes(value: unknown, max: number): number | undefined {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max ? value as number : undefined;
}

function list(value: unknown, max: number): any[] {
  return Array.isArray(value) ? value.slice(0, max) : [];
}

function cleanDirection(raw: any): MetroAssistantDirection | null {
  const heading = cleanText(raw?.heading, 40);
  if (!heading) return null;
  const out: MetroAssistantDirection = { heading, trains: [] };
  const platform = cleanText(raw?.platform, 12);
  if (platform) out.platform = platform;
  if (raw?.lineEnd === true) out.lineEnd = true;
  if (raw?.noService === true) out.noService = true;
  for (const t of list(raw?.trains, MAX_BOARD_TRAINS)) {
    const minutes = wholeMinutes(t?.minutes, 600);
    if (minutes === undefined) continue;
    const train: MetroAssistantTrain = { minutes, live: t?.live === true };
    const time = clock(t?.time);
    if (time && !train.live) train.time = time;
    out.trains.push(train);
  }
  const first = clock(raw?.first);
  const last = clock(raw?.last);
  if (first) out.first = first;
  if (last) out.last = last;
  const level = raw?.crowd?.level;
  const hour = raw?.crowd?.hour;
  if ([1, 2, 3, 4].includes(level) && Number.isInteger(hour) && hour >= 0 && hour < 24) out.crowd = { level, hour };
  return out;
}

function cleanTrip(raw: any): MetroAssistantTrip | null {
  const origin = cleanText(raw?.origin, MAX_NAME);
  const destination = cleanText(raw?.destination, MAX_NAME);
  if (!origin || !destination) return null;
  const trip: MetroAssistantTrip = { origin, destination, fares: [], legs: [], transfers: [], departures: [], headways: [] };
  for (const f of list(raw?.fares, MAX_FARES)) {
    const label = cleanText(f?.label, 16);
    if (label && Number.isInteger(f?.price) && f.price > 0 && f.price < 1000) trip.fares.push({ label, price: f.price });
  }
  const travelMin = wholeMinutes(raw?.travelMin, 600);
  if (travelMin !== undefined && travelMin > 0) trip.travelMin = travelMin;
  for (const l of list(raw?.legs, MAX_LEGS)) {
    const line = cleanText(l?.line, MAX_NAME);
    const from = cleanText(l?.from, MAX_NAME);
    const to = cleanText(l?.to, MAX_NAME);
    const stops = wholeMinutes(l?.stops, 200);
    const rideMin = wholeMinutes(l?.rideMin, 600);
    if (line && from && to && stops !== undefined && rideMin !== undefined) trip.legs.push({ line, from, to, stops, rideMin });
  }
  for (const x of list(raw?.transfers, MAX_LEGS)) {
    const station = cleanText(x?.station, MAX_NAME);
    if (!station) continue;
    const walkMin = wholeMinutes(x?.walkMin, 60);
    trip.transfers.push({ station, ...(walkMin !== undefined && { walkMin }), ...(x?.sameLine === true && { sameLine: true }) });
  }
  for (const d of list(raw?.departures, MAX_DEPARTURES)) {
    const dep = clock(d?.dep);
    if (!dep) continue;
    const out: MetroAssistantDeparture = { dep };
    const arr = clock(d?.arr);
    if (arr) out.arr = arr;
    const heading = cleanText(d?.heading, 40);
    if (heading) out.heading = heading;
    const legs = list(d?.legs, MAX_LEGS).map((l: any) => {
      const leg: NonNullable<MetroAssistantDeparture['legs']>[number] = {};
      const ld = clock(l?.dep);
      const la = clock(l?.arr);
      const lh = cleanText(l?.heading, 40);
      const wait = wholeMinutes(l?.waitMin, 120);
      if (ld) leg.dep = ld;
      if (la) leg.arr = la;
      if (lh) leg.heading = lh;
      if (wait !== undefined) leg.waitMin = wait;
      return leg;
    });
    if (legs.length > 1) out.legs = legs;
    trip.departures.push(out);
  }
  if (raw?.untimed === true) trip.untimed = true;
  if (raw?.noRoute === true) trip.noRoute = true;
  const platform = cleanText(raw?.platform, 12);
  if (platform) trip.platform = platform;
  for (const h of list(raw?.headways, MAX_LEGS)) {
    const line = cleanText(h?.line, MAX_NAME);
    const minMin = wholeMinutes(h?.minMin, 120);
    const maxMin = wholeMinutes(h?.maxMin, 120);
    if (line && minMin !== undefined && maxMin !== undefined && minMin > 0 && maxMin >= minMin) trip.headways.push({ line, minMin, maxMin });
  }
  return trip;
}

/** 重新驗證瀏覽器送來的捷運資料；不合格的丟掉，不猜。 */
export function sanitizeMetroData(raw: unknown): MetroAssistantData | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, any>;
  const system = cleanText(r.system, 16);
  if (!system) return undefined;
  const mode = r.mode === 'od' ? 'od' : 'board';
  const data: MetroAssistantData = { system, mode, alerts: [] };
  if (mode === 'board' && r.board && typeof r.board === 'object') {
    const station = cleanText(r.board.station, MAX_NAME);
    const lines = list(r.board.lines, MAX_LINES).flatMap((l: any) => {
      const line = cleanText(l?.line, MAX_NAME);
      const directions = list(l?.directions, MAX_DIRECTIONS).map(cleanDirection).filter((d): d is MetroAssistantDirection => d !== null);
      return line && directions.length ? [{ line, directions }] : [];
    });
    if (station && lines.length) data.board = { station, lines };
  }
  if (mode === 'od') {
    const trip = cleanTrip(r.trip);
    if (trip) data.trip = trip;
  }
  data.alerts = list(r.alerts, MAX_ALERTS).map((a) => cleanText(a, 80)).filter(Boolean);
  return data;
}

export function metroHasData(data: MetroAssistantData | undefined): boolean {
  return Boolean(data && (data.board || data.trip));
}

/* ───────────────────────────── 時間 ───────────────────────────── */

/** 凌晨 0~3 點算前一天的 24~27 點（捷運營運日 03:00 換日）。 */
function serviceMin(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h < 3 ? h + 24 : h) * 60 + m;
}

function minutesBetween(from: string, to: string): number {
  const d = serviceMin(to) - serviceMin(from);
  return d >= 0 ? d : d + 1440;
}

function upcomingDepartures(trip: MetroAssistantTrip, nowClock: string): MetroAssistantDeparture[] {
  const now = serviceMin(nowClock);
  return trip.departures.filter((d) => serviceMin(d.dep) >= now);
}

const CROWD_WORDS: Record<'zh-TW' | 'en', Record<1 | 2 | 3 | 4, string>> = {
  'zh-TW': { 1: '寬鬆', 2: '普通', 3: '較擠', 4: '很擠' },
  en: { 1: 'roomy', 2: 'moderate', 3: 'busy', 4: 'very busy' },
};

/* ─────────────────────────── 規則直接回答 ─────────────────────────── */

type MetroIntent = 'next' | 'first' | 'last' | 'fare' | 'duration' | 'count';

const METRO_INTENTS: Array<[MetroIntent, RegExp]> = [
  ['next', /下一班|下班車|最近(的)?一班|幾分(鐘)?(後)?(到|來|進站)|多久(會)?(到站|來|進站)|next( train| one)?\b|when.*(come|arrive)/i],
  ['first', /首班|頭班|第一班|最早(的)?(一班|班次|車)?|first train|earliest/i],
  ['last', /末班|尾班|最後一班|最晚(的)?(一班|班次|車)?|last train|latest train/i],
  ['fare', /票價|多少錢|車資|幾塊|要錢|fare|how much|price|cost/i],
  ['duration', /坐多久|搭多久|要多久|車程|多久(才)?(會)?到(?!站)|how long|travel time|ride time/i],
  ['count', /幾班|多少班|how many trains/i],
];

export function detectMetroIntent(message: string): MetroIntent | null {
  const text = message.trim();
  if (!text || text.length > 40) return null;
  const hits = METRO_INTENTS.filter(([, re]) => re.test(text));
  return hits.length === 1 ? hits[0][0] : null;
}

const METRO_COPY = {
  'zh-TW': {
    outside: '我是本站的乘車小幫手，這裡只回答捷運、輕軌的搭車問題，以及你在這裡看到的到站看板和站到站結果。這個問題我沒辦法幫忙，要不要問問下一班車？',
    unclear: '我可以用畫面上的捷運資料回答問題，例如「下一班幾分到？」「末班車幾點？」「票價多少？」「要坐多久？」，也可以說明捷運怎麼搭、本站怎麼用。',
    needSearch: '我需要先有捷運資料才能回答班次問題。請在上方選一個車站看「到站看板」，或用「站到站」查起訖站，再來問我。',
    noTrains: '畫面上這次沒有班次資料，所以我沒有時刻可以參考。可以換個車站，或稍後再看一次。',
    unavailable: 'AI 回答目前暫停，這類問題我先答不了。下一班、首班、末班、票價、車程這類問題仍然可以問。',
  },
  en: {
    outside: "I'm this site's riding helper. Here I only answer questions about riding the metro and light rail, and about the arrivals board and trip results on this screen, so I can't help with that one. Want to ask about the next train?",
    unclear: 'I can answer from the metro data on screen, for example "When is the next train?", "When is the last train?", "How much is the fare?" or "How long is the ride?". I can also explain how to ride the metro and use this site.',
    needSearch: 'I need metro data before I can answer about trains. Pick a station above to see its arrivals board, or search a trip with Station to station, then ask me.',
    noTrains: "There are no train times on screen right now, so I have nothing to go on. Try another station or check again shortly.",
    unavailable: "AI answers are paused right now, so I can't answer that one. You can still ask about the next, first or last train, the fare or the ride time.",
  },
} as const;

export function metroCopy(lang: 'zh-TW' | 'en') {
  return METRO_COPY[lang] ?? METRO_COPY['zh-TW'];
}

function trainPhrase(t: MetroAssistantTrain, zh: boolean): string {
  if (t.live) {
    return t.minutes === 0 ? (zh ? '進站中（即時）' : 'arriving now (live)') : (zh ? `約 ${t.minutes} 分到站（即時）` : `in about ${t.minutes} min (live)`);
  }
  const at = t.time ? (zh ? `表定 ${t.time}` : `scheduled ${t.time}`) : (zh ? '表定' : 'scheduled');
  return t.minutes === 0 ? (zh ? `${at}，即將發車` : `${at}, leaving now`) : (zh ? `${at}，約 ${t.minutes} 分後` : `${at}, in about ${t.minutes} min`);
}

function directionLabel(line: string, d: MetroAssistantDirection, zh: boolean): string {
  return zh ? `${line} ${d.heading}` : `${line} ${d.heading}`;
}

/**
 * 能直接用畫面上的資料回答就回答；不能回傳 null 交給模型。
 * now 是台北的 HH:MM。
 */
export function answerMetroLocally(message: string, data: MetroAssistantData | undefined, lang: 'zh-TW' | 'en', nowClock: string): string | null {
  const intent = detectMetroIntent(message);
  if (!intent) return null;
  const zh = lang === 'zh-TW';
  const copy = metroCopy(lang);
  if (!data || !metroHasData(data)) return copy.needSearch;
  const alertNote = data.alerts.length
    ? (zh ? `\n營運公告：${data.alerts.join('；')}` : `\nService notice: ${data.alerts.join('; ')}`)
    : '';

  if (data.mode === 'board' && data.board) {
    const board = data.board;
    const rows: string[] = [];
    for (const l of board.lines) {
      for (const d of l.directions) {
        const label = directionLabel(l.line, d, zh);
        if (d.lineEnd || d.noService) continue;
        if (intent === 'next') {
          const [a, b] = d.trains;
          if (!a) {
            rows.push(zh ? `・${label}：目前沒有班次資料` : `- ${label}: no train times right now`);
            continue;
          }
          const platform = d.platform ? (zh ? `（${d.platform} 月台）` : ` (platform ${d.platform})`) : '';
          rows.push(zh
            ? `・${label}${platform}：${trainPhrase(a, zh)}${b ? `，再下一班${trainPhrase(b, zh)}` : ''}`
            : `- ${label}${platform}: ${trainPhrase(a, zh)}${b ? `, then ${trainPhrase(b, zh)}` : ''}`);
        } else if (intent === 'first' || intent === 'last') {
          const value = intent === 'first' ? d.first : d.last;
          rows.push(value
            ? (zh ? `・${label}：${value}` : `- ${label}: ${value}`)
            : (zh ? `・${label}：沒有資料` : `- ${label}: not available`));
        }
      }
    }
    if (intent === 'next' || intent === 'first' || intent === 'last') {
      if (rows.length === 0) return copy.noTrains;
      const head = intent === 'next'
        ? (zh ? `現在 ${nowClock}，${board.station}站接下來的車：` : `It's ${nowClock}. Next trains at ${board.station}:`)
        : intent === 'first'
          ? (zh ? `${board.station}站今天的首班車（表定）：` : `First trains today at ${board.station} (scheduled):`)
          : (zh ? `${board.station}站今天的末班車（表定）：` : `Last trains today at ${board.station} (scheduled):`);
      return `${head}\n${rows.join('\n')}${alertNote}`;
    }
    if (intent === 'fare' || intent === 'duration') {
      return zh
        ? '到站看板沒有票價和車程。切到「站到站」選好起訖站，我就能告訴你票價和要坐多久。'
        : "The arrivals board doesn't show fares or ride times. Switch to Station to station and pick both stations, and I can tell you the fare and ride time.";
    }
    return null;
  }

  const trip = data.trip;
  if (!trip) return copy.needSearch;
  const route = `${trip.origin} → ${trip.destination}`;
  if (trip.noRoute) {
    return zh ? `${route} 這次查不到捷運路線，所以我沒有車程和班次可以參考。` : `No metro route was found for ${route}, so I have no ride time or trains to go on.`;
  }
  const upcoming = upcomingDepartures(trip, nowClock);
  const untimedNote = trip.untimed
    ? (zh ? '其中有一段沒有時刻表，要依現場班次。' : 'One part of the trip has no timetable, so take the next train on site.')
    : '';
  const headwayNote = trip.headways.length
    ? trip.headways.map((h) => {
        const span = h.minMin === h.maxMin ? `${h.minMin}` : `${h.minMin}–${h.maxMin}`;
        return zh ? `${h.line}現在約 ${span} 分一班。` : `${h.line} runs about every ${span} min now.`;
      }).join(zh ? '' : ' ')
    : '';

  switch (intent) {
    case 'next': {
      const next = upcoming[0];
      if (!next) {
        return trip.untimed
          ? (zh ? `${route} 有一段沒有時刻表，請依現場班次。${headwayNote}` : `Part of ${route} has no timetable; take the next train on site. ${headwayNote}`.trim())
          : (zh ? `今天 ${route} 在結果裡已經沒有還沒開的班次了。` : `There are no more ${route} trains left today in your results.`);
      }
      const wait = minutesBetween(nowClock, next.dep);
      const heading = next.heading ? (zh ? `往${next.heading}的車，` : ` (toward ${next.heading})`) : '';
      const platform = trip.platform ? (zh ? `在 ${trip.platform} 號月台搭，` : ` from platform ${trip.platform}`) : '';
      const arr = next.arr ? (zh ? `、${next.arr} 到` : `, arrives ${next.arr}`) : '';
      const after = upcoming[1] ? (zh ? `再下一班 ${upcoming[1].dep}。` : ` The one after leaves ${upcoming[1].dep}.`) : '';
      return zh
        ? `現在 ${nowClock}，${route} 下一班是${heading}${platform}表定 ${next.dep} 開（約 ${wait} 分後）${arr}。${after}${untimedNote}${alertNote}`
        : `It's ${nowClock}. The next ${route} train${heading}${platform} is scheduled at ${next.dep} (in about ${wait} min)${arr}.${after} ${untimedNote}${alertNote}`.trim();
    }
    case 'last': {
      const last = trip.departures[trip.departures.length - 1];
      if (!last) return copy.noTrains;
      const arr = last.arr ? (zh ? `，${last.arr} 到` : `, arriving ${last.arr}`) : '';
      return zh
        ? `結果裡 ${route} 今天最後一班是表定 ${last.dep} 開${arr}。${untimedNote}${alertNote}`
        : `The last ${route} train in your results today is scheduled at ${last.dep}${arr}. ${untimedNote}${alertNote}`.trim();
    }
    case 'first':
      return zh
        ? '站到站的結果只列查詢之後的班次，看不到首班車。切到「到站看板」選起站，就能看到每個方向今天的首末班。'
        : 'Station-to-station results only list trains after your search, so the first train is not there. Open the arrivals board for your origin to see each direction’s first and last train today.';
    case 'fare': {
      if (trip.fares.length === 0) {
        return zh ? `${route} 這次沒有票價資料。` : `There is no fare data for ${route}.`;
      }
      const list = trip.fares.map((f) => `${f.label} NT$${f.price}`).join(zh ? '、' : ', ');
      return zh ? `${route} 的票價：${list}。` : `Fares for ${route}: ${list}.`;
    }
    case 'duration': {
      if (trip.travelMin === undefined) return zh ? `${route} 這次沒有車程資料。` : `There is no ride time for ${route}.`;
      const transfers = trip.transfers.length
        ? (zh
          ? `，要在${trip.transfers.map((x) => x.station).join('、')}轉乘`
          : `, changing at ${trip.transfers.map((x) => x.station).join(', ')}`)
        : '';
      const wait = trip.transfers.length ? (zh ? '（不含候車）' : ' (not counting waits)') : '';
      return zh
        ? `${route} 車程約 ${trip.travelMin} 分${wait}${transfers}。${untimedNote}`
        : `${route} takes about ${trip.travelMin} min${wait}${transfers}. ${untimedNote}`.trim();
    }
    case 'count': {
      return zh
        ? `結果裡 ${route} 現在 ${nowClock} 之後還有 ${upcoming.length} 班（表定）。${untimedNote}`
        : `Your ${route} results list ${upcoming.length} scheduled trains after ${nowClock}. ${untimedNote}`.trim();
    }
  }
  return null;
}

/* ───────────────────────────── 模型 ───────────────────────────── */

/** 系統提示裡的資料區塊（英文標籤，站名照原文）。 */
export function metroDataBlock(data: MetroAssistantData | undefined, nowClock: string): string {
  if (!data || !metroHasData(data)) {
    return `Tab: metro${data ? ` (${data.system})` : ''}\nNo station or trip is on screen yet, so there are no train times.`;
  }
  const lines: string[] = [`Tab: metro, system ${data.system}`];
  if (data.mode === 'board' && data.board) {
    lines.push(`Screen: arrivals board for ${data.board.station} station. "live" minutes are TDX real-time readings; "scheduled" ones come from the static timetable. First/last are today's scheduled trains. Crowding is historical (usual level for that hour), never live.`);
    for (const l of data.board.lines) {
      for (const d of l.directions) {
        const parts = [`${l.line} ${d.heading}`];
        if (d.platform) parts.push(`platform ${d.platform}`);
        if (d.lineEnd) parts.push('terminus: no trains onward');
        if (d.noService) parts.push('no service from here this way');
        if (d.trains.length) {
          parts.push(`trains: ${d.trains.map((t) => t.live ? `${t.minutes} min (live)` : `${t.time ?? '?'} scheduled, ${t.minutes} min`).join('; ')}`);
        } else if (!d.lineEnd && !d.noService) {
          parts.push('trains: none listed');
        }
        if (d.first || d.last) parts.push(`first ${d.first ?? '?'}, last ${d.last ?? '?'}`);
        if (d.crowd) parts.push(`usual crowding at ${d.crowd.hour}:00: ${CROWD_WORDS.en[d.crowd.level]}`);
        lines.push(parts.join(' | '));
      }
    }
  } else if (data.trip) {
    const t = data.trip;
    lines.push(`Screen: station-to-station trip ${t.origin} → ${t.destination}. All departure times are scheduled (static timetable), listed from the time of the search.`);
    if (t.noRoute) lines.push('No metro route was found for this pair.');
    if (t.fares.length) lines.push(`Fares (NT$): ${t.fares.map((f) => `${f.label} ${f.price}`).join('; ')}`);
    else lines.push('Fares: none in the data.');
    if (t.travelMin !== undefined) lines.push(`Ride time: about ${t.travelMin} min${t.transfers.length ? ' including transfer walks, not waits' : ''}`);
    if (t.legs.length) lines.push(`Legs: ${t.legs.map((l) => `${l.line} ${l.from}→${l.to}, ${l.stops} stops, ${l.rideMin} min`).join(' / ')}`);
    if (t.transfers.length) {
      lines.push(`Transfers: ${t.transfers.map((x) => `${x.station}${x.sameLine ? ' (change trains on the same line)' : ''}${x.walkMin !== undefined ? `, walk ${x.walkMin} min` : ''}`).join(' / ')}`);
    }
    if (t.platform) lines.push(`Origin platform: ${t.platform}`);
    if (t.untimed) lines.push('One leg has no timetable: riders take the next train on site; do not give clock times for that leg.');
    if (t.headways.length) lines.push(`Published headways now: ${t.headways.map((h) => `${h.line} every ${h.minMin === h.maxMin ? h.minMin : `${h.minMin}-${h.maxMin}`} min`).join('; ')}`);
    const upcoming = upcomingDepartures(t, nowClock);
    lines.push(`Departures still to leave (dep-arr | toward | in N min | legs):`);
    if (upcoming.length) {
      for (const d of upcoming) {
        const parts = [`${d.dep}-${d.arr ?? '?'}`];
        if (d.heading) parts.push(`toward ${d.heading}`);
        parts.push(`in ${minutesBetween(nowClock, d.dep)} min`);
        if (d.arr) parts.push(`ride ${minutesBetween(d.dep, d.arr)} min`);
        if (d.legs) parts.push(d.legs.map((l) => `${l.dep ?? '?'}-${l.arr ?? '?'}${l.heading ? ` toward ${l.heading}` : ''}${l.waitMin ? ` wait ${l.waitMin} min` : ''}`).join(' > '));
        lines.push(parts.join(' | '));
      }
    } else {
      lines.push('(none)');
    }
  }
  if (data.alerts.length) lines.push(`Operator notices: ${data.alerts.join(' / ')}`);
  return lines.join('\n');
}

/** 回覆裡可以出現的時間、分鐘數、金額（都來自畫面上的資料）。 */
export function metroGroundedFacts(data: MetroAssistantData | undefined, nowClock: string): { times: Set<string>; minutes: Set<number>; fares: Set<number> } {
  const times = new Set<string>();
  const minutes = new Set<number>();
  const fares = new Set<number>();
  const addMinutes = (m: number | undefined) => {
    if (m === undefined) return;
    // 問和答之間時間會走，前後差一分鐘都算
    for (const v of [m - 1, m, m + 1]) if (v >= 0) minutes.add(v);
  };
  if (!data) return { times, minutes, fares };
  for (const l of data.board?.lines ?? []) {
    for (const d of l.directions) {
      for (const t of d.trains) {
        addMinutes(t.minutes);
        if (t.time) times.add(t.time);
      }
      if (d.first) times.add(d.first);
      if (d.last) times.add(d.last);
    }
  }
  const trip = data.trip;
  if (trip) {
    for (const f of trip.fares) fares.add(f.price);
    addMinutes(trip.travelMin);
    for (const l of trip.legs) addMinutes(l.rideMin);
    for (const x of trip.transfers) addMinutes(x.walkMin);
    for (const h of trip.headways) { addMinutes(h.minMin); addMinutes(h.maxMin); }
    for (const d of trip.departures) {
      times.add(d.dep);
      if (d.arr) { times.add(d.arr); addMinutes(minutesBetween(d.dep, d.arr)); }
      addMinutes(minutesBetween(nowClock, d.dep));
      for (const l of d.legs ?? []) {
        if (l.dep) times.add(l.dep);
        if (l.arr) times.add(l.arr);
        addMinutes(l.waitMin);
      }
    }
  }
  return { times, minutes, fares };
}

const MINUTES_IN_TEXT = /(?<![\d:：.])(\d{1,3})\s*(?:分鐘|分(?![之鐘])|min(?:ute)?s?\b)/gi;

/** 「N 分」「N min」裡找不到依據的片段（捷運才檢查；台鐵的車程由 HH:MM 檢查涵蓋）。 */
export function findUngroundedMinutes(text: string, allowed: Set<number>, userText = ''): string[] {
  const fromUser = new Set<number>();
  for (const m of userText.matchAll(MINUTES_IN_TEXT)) fromUser.add(Number(m[1]));
  const problems: string[] = [];
  for (const m of text.matchAll(MINUTES_IN_TEXT)) {
    // 「8 分 30 秒」之類不會出現；「幾分」的「幾」不是數字，不會被抓
    const n = Number(m[1]);
    if (!allowed.has(n) && !fromUser.has(n)) problems.push(m[0]);
  }
  return problems;
}
