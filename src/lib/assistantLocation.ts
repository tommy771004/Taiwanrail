/**
 * assistantLocation.ts — AI 乘車助理的「離我最近的站」「我在哪」，純函式（瀏覽器與伺服器共用）。
 *
 * 流程：瀏覽器先用 detectLocationIntent 認出問題要位置，在對話裡問使用者要不要用目前位置；
 * 使用者按了「使用我目前的位置」才呼叫瀏覽器定位（權限已經是 granted 時直接定位，不再問）。
 * 最近的站在瀏覽器裡用網站已有的站點資料算（assistantNearby.ts），
 * 送到伺服器的只有站名、路線名和四捨五入的距離（NearbyData），沒有座標；也不寫進任何儲存。
 * 伺服器用 answerNearbyLocally 直接回答，追問才交給模型（nearbyDataBlock），
 * 模型回覆裡的公尺、公里、走路分鐘、車數、時間都要對得上這份資料（nearbyGroundedFacts）。
 *
 * 天氣不在助理的範圍內：問天氣不會要位置，直接說查不到（weatherReply）。
 * 拒絕定位、瀏覽器不能定位、定位失敗，都在瀏覽器裡用固定的話回答，不送伺服器、不算次數。
 *
 * 這個檔案不 import railAssistant.ts（它會 import 這裡）。
 */

export type NearbyKind = 'train' | 'hsr' | 'metro' | 'bus' | 'bike';
export const NEARBY_KINDS: readonly NearbyKind[] = ['train', 'hsr', 'metro', 'bus', 'bike'];
type Lang = 'zh-TW' | 'en';
type Tab = 'train' | 'hsr' | 'metro' | 'plan' | 'bus' | 'bike';

/** 各種站最遠找到多遠（公尺）；超過就說「N 公里內沒有」 */
export const NEARBY_MAX_M: Record<NearbyKind, number> = {
  train: 30_000,
  hsr: 80_000,
  metro: 10_000,
  bus: 2_000,
  // /api/youbike 只回 1.5 公里內的站
  bike: 1_500,
};
/** 位置讀數多久以後不再拿來回答（分鐘） */
export const NEARBY_MAX_AGE_MIN = 10;
/** 定位誤差超過這麼多公尺，回答會提醒結果可能不準 */
export const NEARBY_POOR_ACCURACY_M = 500;
/** 走路每分鐘幾公尺（跟單車分頁一樣） */
const WALK_M_PER_MIN = 75;
/** 超過這個距離不說走路要幾分鐘 */
const WALK_MAX_M = 2_000;

export interface NearbyPlace {
  kind: NearbyKind;
  name: string;
  /** 捷運路線名（「板南線」） */
  line?: string;
  /** 直線距離，四捨五入到 10 公尺 */
  distanceM: number;
  /** YouBike：可借車數、可還空位（讀數時間 = NearbyData.at） */
  bikes?: number;
  docks?: number;
}

export interface NearbyData {
  /** 取得位置的時間（ISO） */
  at: string;
  /** 定位誤差（公尺，四捨五入到 10 公尺） */
  accuracyM: number;
  /** 找過的種類 */
  searched: NearbyKind[];
  /** 找過但資料讀不到的種類（站點檔失敗、YouBike 查不到） */
  failed: NearbyKind[];
  /** 每種最近的一個（範圍內才有） */
  places: NearbyPlace[];
}

export type LocationIntent =
  | { type: 'weather' }
  | { type: 'nearest'; kinds: NearbyKind[] }
  | { type: 'whereAmI'; kinds: NearbyKind[] };

/* ───────────────────────────── 認問題 ───────────────────────────── */

const KIND_WORDS: Array<[NearbyKind, RegExp]> = [
  ['hsr', /高鐵|\bt?hsr\b|high[\s-]?speed/i],
  ['train', /台鐵|臺鐵|火車|\btra\b|train station|railway station/i],
  ['metro', /捷運|輕軌|\bmrt\b|\bmetro\b|subway|light rail/i],
  ['bus', /公車|巴士|客運|\bbus(?:es)?\b/i],
  ['bike', /youbike|ubike|微笑單車|單車|腳踏車|自行車|\bbikes?\b/i],
];
const STATION_WORD = /站|stations?\b|stops?\b|docks?\b/i;
/** 「離我」「我附近」「nearest」這種以自己為中心的說法 */
const NEAR_ME = /離我|我(?:這|那)?(?:附近|旁邊|周圍|周邊)|靠近我|我這(?:邊|裡)|我所在|目前位置|現在位置|所在位置|附近|near me|nearby|close to me|around me|closest|nearest/i;
const NEAREST_WORD = /最近|最靠近/;
/** 「台北車站附近」是問那個站，不是問使用者在哪 */
const NAMED_PLACE_NEAR = /[㐀-鿿]站(?:的)?(?:附近|周邊|旁邊)/;
const ME_WORD = /離我|我(?:這|那)?(?:附近|旁邊|周圍|周邊)|靠近我|我這|我所在/;
const WHERE_AM_I = /我(?:現在|目前|人)?(?:是)?在哪|我(?:現在|目前)?在什麼地方|我(?:的|現在的|目前的)位置|我在哪個?(?:站|區)|where am i\b|my (?:current )?location/i;
const WEATHER = /天氣|氣溫|溫度|下雨|降雨|雨量|颱風|帶傘|紫外線|空氣品質|\bweather\b|forecast|\brain(?:ing|y)?\b|temperature|typhoon|\bumbrella\b/i;
/** 找餐廳、景點等不是找站，交給一般的範圍判斷 */
const NOT_A_STATION = /美食|餐廳|小吃|好吃|吃什麼|景點|好玩|飯店|旅館|住宿|民宿|咖啡|夜市|停車場|加油站|廁所|便利商店|超商|ATM|醫院|藥局|restaurant|food|hotel|toilet|parking/i;
const TIMETABLE = /班|幾點|時刻|發車/;
/** 「颱風天高鐵會停駛嗎」是問車，不是問天氣 */
const ABOUT_RIDING = /班|車|站|誤點|延誤|停駛|停開|停班|月台|票|delay|cancel|train|station|service|running/i;

/** 沒說哪一種站時，在這個分頁找哪些 */
function defaultKinds(tab: Tab): NearbyKind[] {
  switch (tab) {
    case 'train': return ['train'];
    case 'hsr': return ['hsr'];
    case 'metro': return ['metro'];
    case 'bus': return ['bus'];
    case 'bike': return ['bike'];
    default: return ['train', 'hsr', 'metro'];
  }
}

/**
 * 問題要不要用使用者的位置。天氣先認（但「下雨了，最近的捷運站在哪」還是找站），
 * 問天氣永遠不要位置。長句、夾雜別的要求的不認，交給模型。
 */
export function detectLocationIntent(message: string, tab: Tab = 'train'): LocationIntent | null {
  const text = message.trim();
  if (!text || text.length > 80) return null;
  const kinds = KIND_WORDS.filter(([, re]) => re.test(text)).map(([k]) => k);
  const aboutNamedPlace = NAMED_PLACE_NEAR.test(text) && !ME_WORD.test(text);
  const nearMe = NEAR_ME.test(text) && !aboutNamedPlace;
  const nearest = NEAREST_WORD.test(text) && STATION_WORD.test(text) && !TIMETABLE.test(text) && !aboutNamedPlace;
  if (!NOT_A_STATION.test(text) && ((nearMe && (STATION_WORD.test(text) || kinds.length > 0)) || nearest)) {
    return { type: 'nearest', kinds: kinds.length ? kinds : defaultKinds(tab) };
  }
  if (WEATHER.test(text) && kinds.length === 0 && !ABOUT_RIDING.test(text)) return { type: 'weather' };
  if (WHERE_AM_I.test(text)) return { type: 'whereAmI', kinds: kinds.length ? kinds : ['train', 'hsr', 'metro'] };
  return null;
}

/**
 * 這個分頁畫面上已經有「附近」的資料（單車的附近站點、公車的附近站位），
 * 只問這一種時讓分頁自己回答，不再要位置。
 */
export function tabAlreadyNearby(intent: LocationIntent, tab: Tab, tabHasNearby: boolean): boolean {
  if (intent.type !== 'nearest' || !tabHasNearby) return false;
  return intent.kinds.length === 1 && intent.kinds[0] === tab;
}

/* ───────────────────────────── 算最近 ───────────────────────────── */

export interface NearbyPoint {
  name: string;
  line?: string;
  lat: number;
  lon: number;
}

export function haversineM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6_371_000;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2
    + Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export const roundDistance = (m: number): number => Math.round(m / 10) * 10;

/** 範圍內最近的一點；沒有座標的點跳過，範圍內沒有就回 null。 */
export function nearestPoint(lat: number, lon: number, points: readonly NearbyPoint[], kind: NearbyKind): NearbyPlace | null {
  let best: NearbyPoint | null = null;
  let bestM = Infinity;
  for (const p of points) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    const m = haversineM(lat, lon, p.lat, p.lon);
    if (m < bestM) { bestM = m; best = p; }
  }
  if (!best || bestM > NEARBY_MAX_M[kind]) return null;
  return { kind, name: best.name, ...(best.line && { line: best.line }), distanceM: roundDistance(bestM) };
}

/* ───────────────────────────── 清理 ───────────────────────────── */

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f<>`"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

const isKind = (v: unknown): v is NearbyKind => NEARBY_KINDS.includes(v as NearbyKind);
const intIn = (v: unknown, max: number): number | undefined =>
  (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : undefined);

/**
 * 重新驗證瀏覽器送來的位置結果；不合格的丟掉。
 * 有座標的欄位一律不收（就算瀏覽器送了也丟掉），太舊的整份不要。
 */
export function sanitizeNearby(raw: unknown, now: Date = new Date()): NearbyData | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, any>;
  const at = typeof r.at === 'string' ? Date.parse(r.at) : NaN;
  if (!Number.isFinite(at)) return undefined;
  const ageMin = (now.getTime() - at) / 60_000;
  if (ageMin > NEARBY_MAX_AGE_MIN || ageMin < -2) return undefined;
  const accuracyM = intIn(r.accuracyM, 100_000);
  if (accuracyM === undefined) return undefined;
  const kinds = (v: unknown) => [...new Set(Array.isArray(v) ? v.filter(isKind) : [])];
  const searched = kinds(r.searched);
  const failed = kinds(r.failed).filter((k) => searched.includes(k));
  const seen = new Set<NearbyKind>();
  const places: NearbyPlace[] = (Array.isArray(r.places) ? r.places : []).flatMap((p: any) => {
    if (!p || typeof p !== 'object' || !isKind(p.kind) || seen.has(p.kind) || !searched.includes(p.kind)) return [];
    const name = cleanText(p.name, 40);
    const distanceM = intIn(p.distanceM, NEARBY_MAX_M[p.kind as NearbyKind]);
    if (!name || distanceM === undefined) return [];
    seen.add(p.kind);
    const line = cleanText(p.line, 24);
    const bikes = p.kind === 'bike' ? intIn(p.bikes, 500) : undefined;
    const docks = p.kind === 'bike' ? intIn(p.docks, 500) : undefined;
    return [{
      kind: p.kind,
      name,
      ...(line && { line }),
      distanceM: roundDistance(distanceM),
      ...(bikes !== undefined && { bikes }),
      ...(docks !== undefined && { docks }),
    }];
  });
  return { at: new Date(at).toISOString(), accuracyM: roundDistance(accuracyM), searched, failed, places };
}

/* ───────────────────────────── 回答 ───────────────────────────── */

function taipeiClock(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('hour')}:${get('minute')}`;
}

/** 1 公里內說公尺（10 公尺為單位），以上說公里（一位小數） */
export function formatDistance(m: number, lang: Lang): string {
  if (m < 1000) return lang === 'en' ? `${roundDistance(m)} m` : `${roundDistance(m)} 公尺`;
  const km = Math.round(m / 100) / 10;
  return lang === 'en' ? `${km} km` : `${km} 公里`;
}

export const walkMinutes = (m: number): number => Math.max(1, Math.ceil(m / WALK_M_PER_MIN));

const KIND_LABEL: Record<NearbyKind, { zh: string; en: string }> = {
  train: { zh: '台鐵車站', en: 'TRA station' },
  hsr: { zh: '高鐵站', en: 'THSR station' },
  metro: { zh: '捷運／輕軌站', en: 'metro or light-rail station' },
  bus: { zh: '公車站牌', en: 'bus stop' },
  bike: { zh: 'YouBike 站', en: 'YouBike dock' },
};

export const kindLabel = (k: NearbyKind, lang: Lang): string => (lang === 'en' ? KIND_LABEL[k].en : KIND_LABEL[k].zh);

/** 問天氣：目前不在助理的範圍內 */
export function weatherReply(lang: Lang): string {
  return lang === 'en'
    ? "I can't look up the weather yet. I can only help with getting around: timetables, stations, buses and YouBike."
    : '我目前還不能查天氣，只能回答乘車相關的問題，例如班次、車站、公車和 YouBike。';
}

/** 定位沒拿到時的說法（瀏覽器裡直接回答，不送伺服器、不算次數） */
export type LocateFailure = 'denied' | 'unsupported' | 'unavailable' | 'declined';

export function locateFailureReply(reason: LocateFailure, lang: Lang): string {
  const en = lang === 'en';
  switch (reason) {
    case 'denied':
      return en
        ? "Location access is turned off for this site, so I can't find the station nearest you. You can allow it in your browser's site settings, or pick a station on the tab yourself."
        : '這個網站的位置權限是關閉的，所以我找不到離你最近的站。你可以在瀏覽器的網站設定裡開啟位置權限，或直接在分頁上選站。';
    case 'unsupported':
      return en
        ? "This browser can't share your location, so I can't find the station nearest you. You can pick a station on the tab yourself."
        : '這個瀏覽器不能提供位置，所以我找不到離你最近的站。你可以直接在分頁上選站。';
    case 'unavailable':
      return en
        ? "I couldn't get your location this time (the signal may be weak or location may be off on your device). You can ask again, or pick a station on the tab yourself."
        : '這次沒有取得你的位置，可能是訊號不好，或裝置的定位功能沒開。你可以再問一次，或直接在分頁上選站。';
    case 'declined':
      return en
        ? "OK, I won't use your location. You can pick a station on the tab yourself, or ask me again any time."
        : '好的，不使用你的位置。你可以直接在分頁上選站，之後想用也可以再問我。';
  }
}

/** 沒有位置資料就問了（舊版頁面、或資料已過期） */
function needLocationReply(lang: Lang): string {
  return lang === 'en'
    ? 'To find the station nearest you I need your location. Ask again and tap "Use my location".'
    : '要找離你最近的站，我需要你的位置。請再問一次，然後按「使用我目前的位置」。';
}

function placeLine(p: NearbyPlace, lang: Lang, clock: string): string {
  const en = lang === 'en';
  const dist = formatDistance(p.distanceM, lang);
  const walk = p.distanceM <= WALK_MAX_M
    ? (en ? `, about a ${walkMinutes(p.distanceM)}-minute walk` : `，走路約 ${walkMinutes(p.distanceM)} 分鐘`)
    : '';
  const line = p.line ? (en ? ` (${p.line})` : `（${p.line}）`) : '';
  const counts = p.kind === 'bike' && p.bikes !== undefined && p.docks !== undefined
    ? (en ? `. At ${clock} it had ${p.bikes} bikes to rent and ${p.docks} empty docks` : `。${clock} 讀到可借 ${p.bikes} 輛、可還 ${p.docks} 個空位`)
    : '';
  return en
    ? `The nearest ${kindLabel(p.kind, lang)} is ${p.name}${line}, about ${dist} in a straight line${walk}${counts}.`
    : `最近的${kindLabel(p.kind, lang)}是「${p.name}」${line}，直線約 ${dist}${walk}${counts}。`;
}

/**
 * 用位置結果回答「離我最近的站」「我在哪」；問的不是位置就回 null。
 * answeredByTabs：分頁畫面（或其他分頁稍早的畫面）已經有附近的資料，讓分頁自己回答（回 null）。
 * 「我在哪」只說最近的站，不說地址、路名、行政區。
 */
export function answerNearbyLocally(
  message: string,
  nearby: NearbyData | undefined,
  lang: Lang,
  tab: Tab = 'train',
  answeredByTabs = false,
): string | null {
  const intent = detectLocationIntent(message, tab);
  if (!intent || (intent.type === 'nearest' && answeredByTabs)) return null;
  if (intent.type === 'weather') return weatherReply(lang);
  if (!nearby) return needLocationReply(lang);
  const en = lang === 'en';
  const clock = taipeiClock(nearby.at);
  const accuracy = nearby.accuracyM > NEARBY_POOR_ACCURACY_M
    ? (en ? ` (your location may be off by about ${formatDistance(nearby.accuracyM, lang)}, so this may not be exact)` : `（定位誤差約 ${formatDistance(nearby.accuracyM, lang)}，結果可能不準）`)
    : '';
  const head = intent.type === 'whereAmI'
    ? (en
        ? `I don't look up addresses, but here are the stations nearest where you were at ${clock}${accuracy}:`
        : `我不查地址，只用最近的站告訴你大概在哪。依你 ${clock} 的位置${accuracy}：`)
    : (en ? `Based on your location at ${clock}${accuracy}:` : `依你 ${clock} 的位置${accuracy}：`);
  const lines = intent.kinds.map((k) => {
    const p = nearby.places.find((x) => x.kind === k);
    if (p) return placeLine(p, lang, clock);
    if (nearby.failed.includes(k) || !nearby.searched.includes(k)) {
      return en ? `I couldn't read the ${kindLabel(k, lang)} data just now.` : `${kindLabel(k, lang)}的資料暫時讀不到。`;
    }
    return en
      ? `There is no ${kindLabel(k, lang)} within ${formatDistance(NEARBY_MAX_M[k], lang)} of you.`
      : `你附近 ${formatDistance(NEARBY_MAX_M[k], lang)}內沒有${kindLabel(k, lang)}。`;
  });
  const found = intent.kinds.some((k) => nearby.places.some((x) => x.kind === k));
  const tail = found ? (en ? 'Distances are straight-line; the walk is usually a bit longer.' : '距離是直線距離，實際走路會再遠一些。') : '';
  return [head, ...lines, tail].filter(Boolean).join(en ? ' ' : '');
}

/* ───────────────────────────── 給模型 ───────────────────────────── */

/** 給模型的資料區塊（沒有座標、沒有地址） */
export function nearbyDataBlock(nearby: NearbyData): string {
  const clock = taipeiClock(nearby.at);
  const rows = nearby.searched.map((k) => {
    const p = nearby.places.find((x) => x.kind === k);
    if (p) {
      const walk = p.distanceM <= WALK_MAX_M ? `, ~${walkMinutes(p.distanceM)} min walk` : '';
      const counts = p.bikes !== undefined && p.docks !== undefined ? `, ${p.bikes} bikes to rent, ${p.docks} empty docks` : '';
      return `- nearest ${KIND_LABEL[k].en}: ${p.name}${p.line ? ` (${p.line})` : ''}, ${formatDistance(p.distanceM, 'en')} straight-line${walk}${counts}`;
    }
    if (nearby.failed.includes(k)) return `- ${KIND_LABEL[k].en}: data could not be read`;
    return `- ${KIND_LABEL[k].en}: none within ${formatDistance(NEARBY_MAX_M[k], 'en')}`;
  });
  return [
    `Read at ${clock} from the user's device location (accuracy about ${formatDistance(nearby.accuracyM, 'en')}). Coordinates and address are not shared with you.`,
    ...rows,
  ].join('\n');
}

/** 模型回覆可以出現的數字 */
export function nearbyGroundedFacts(nearby: NearbyData): { times: Set<string>; minutes: Set<number>; meters: Set<number>; km: Set<number>; counts: Set<number> } {
  const meters = new Set<number>([nearby.accuracyM]);
  const km = new Set<number>([Math.round(nearby.accuracyM / 100) / 10]);
  const minutes = new Set<number>();
  const counts = new Set<number>();
  for (const k of nearby.searched) {
    const max = NEARBY_MAX_M[k];
    meters.add(max);
    km.add(max / 1000);
  }
  for (const p of nearby.places) {
    meters.add(p.distanceM);
    km.add(Math.round(p.distanceM / 100) / 10);
    if (p.distanceM <= WALK_MAX_M) minutes.add(walkMinutes(p.distanceM));
    if (p.bikes !== undefined) counts.add(p.bikes);
    if (p.docks !== undefined) counts.add(p.docks);
  }
  return { times: new Set([taipeiClock(nearby.at)]), minutes, meters, km, counts };
}
