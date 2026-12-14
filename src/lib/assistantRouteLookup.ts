/**
 * assistantRouteLookup.ts — 助理自己查台鐵／高鐵時刻（瀏覽器端）。
 *
 * 問題裡有起訖站時（assistantRouteQuestion.ts），用網站查詢時同一套 getter 讀靜態時刻表與票價，
 * 組成和畫面查詢一樣的 context 交給助理，所以不用先在畫面上查詢。查到的班次沒有即時誤點和
 * 高鐵剩餘座位（那兩樣要實際查詢才會抓），context.search.lookedUp 讓助理知道這一點。
 * 每題仍然只問一次 AI，配額照算一次；讀的是 /data/ 底下的靜態檔，跟一般查詢一樣。
 */
import {
  getTHSRODFare,
  getTHSRStations,
  getTHSRTimetableOD,
  getTRAODFare,
  getTRAStations,
  getTRATimetableOD,
  type Station,
} from './api';
import { taiwanDateString } from './taiwanDate';
import { buildAssistantContext } from './railAssistantClient';
import { buildTHSRFareMap, buildTRAFareMap, fareForTrain, type FareMap } from './railFares';
import { mentionedDate, operatorOf, parseRouteQuestion, singleStationRole, stationMentions, type RailOperator, type RouteQuestion, type RouteStationName } from './assistantRouteQuestion';
import { normalizeClock, type AssistantContext } from './railAssistant';

export interface AssistantRoute extends RouteQuestion {
  originName: string;
  destName: string;
}

/** 本站日期列能選的天數（App 的 dates 也是 14 天） */
const PICKABLE_DAYS = 14;

function pickableDates(): string[] {
  return Array.from({ length: PICKABLE_DAYS }, (_, i) => taiwanDateString(i));
}

async function stationsOf(transport: RailOperator): Promise<Station[]> {
  return transport === 'hsr' ? getTHSRStations() : getTRAStations();
}

function namesOf(stations: Station[]): RouteStationName[] {
  return stations.map((s) => ({ id: s.StationID, zh: s.StationName?.Zh_tw ?? '', en: s.StationName?.En }));
}

function nameOf(stations: Station[], id: string, zh: boolean): string {
  const st = stations.find((s) => s.StationID === id);
  if (!st) return '';
  return zh ? st.StationName.Zh_tw : st.StationName.En || st.StationName.Zh_tw;
}

/**
 * 這個問題要查哪一段路。問題有講兩個站就用那兩個站；一個站都沒講而且上一題查過，就沿用
 * 上一題的路線（「那最後一班呢」「明天呢」），問題有講日期就換日期。其他情況回傳 null。
 */
export async function findRoute(
  text: string,
  current: RailOperator,
  previous: AssistantRoute | null,
  lang: 'zh-TW' | 'en',
): Promise<AssistantRoute | null> {
  const zh = lang === 'zh-TW';
  const today = taiwanDateString(0);
  const allowed = pickableDates();
  const transport = operatorOf(text, previous?.transport ?? current);
  const stations = await stationsOf(transport);
  if (stations.length === 0) return null;
  const names = namesOf(stations);
  const named = parseRouteQuestion(text, transport, names, today, allowed);
  if (named) {
    const originName = nameOf(stations, named.originId, zh);
    const destName = nameOf(stations, named.destId, zh);
    return originName && destName ? { ...named, originName, destName } : null;
  }
  if (!previous || previous.transport !== transport) return null;
  const mentioned = stationMentions(text, names, transport);
  if (mentioned.length > 1) return null;
  const said = mentionedDate(text, today);
  if (said === null) return null;
  const date = said ?? previous.date;
  if (!allowed.includes(date)) return null;
  if (mentioned.length === 0) return { ...previous, date };
  // 只換一個站：「那到彰化呢」換迄站，「從板橋呢」換起站
  const id = mentioned[0];
  const role = singleStationRole(text, id, names, transport);
  const next = role === 'origin'
    ? { ...previous, date, originId: id, originName: nameOf(stations, id, zh) }
    : { ...previous, date, destId: id, destName: nameOf(stations, id, zh) };
  return next.originId !== next.destId && next.originName && next.destName ? next : null;
}

/** 畫面上已經是同一個查詢（站、日期都一樣）：用畫面的資料就好，那份有誤點和座位 */
export function sameAsScreen(route: AssistantRoute, screen: AssistantContext): boolean {
  const s = screen.search;
  return Boolean(s && !s.lookedUp && screen.transport === route.transport && s.tripType === 'one-way'
    && s.origin === route.originName && s.destination === route.destName && s.date === route.date);
}

/**
 * 讀這段路當天的時刻與票價，換掉 base 裡台鐵／高鐵的那一份；其他分頁的資料、位置照留。
 * 查不到任何班次（或讀檔失敗）回傳 null，讓助理照原本的畫面資料回答。
 */
export async function lookupRoute(route: AssistantRoute, base: AssistantContext): Promise<AssistantContext | null> {
  const hsr = route.transport === 'hsr';
  const [trains, fares] = await Promise.all([
    (hsr ? getTHSRTimetableOD : getTRATimetableOD)(route.originId, route.destId, route.date).catch(() => []),
    (hsr
      ? getTHSRODFare(route.originId, route.destId).then(buildTHSRFareMap)
      : getTRAODFare(route.originId, route.destId).then(buildTRAFareMap)
    ).catch((): FareMap => ({})),
  ]);
  if (trains.length === 0) return null;
  const sorted = [...trains].sort((a, b) =>
    normalizeClock(a.OriginStopTime?.DepartureTime).localeCompare(normalizeClock(b.OriginStopTime?.DepartureTime)));
  const built = buildAssistantContext({
    lang: base.lang,
    transport: route.transport,
    hasResults: true,
    origin: route.originName,
    destination: route.destName,
    date: route.date,
    tripType: 'one-way',
    outbound: sorted,
    returnTrains: [],
    fareOf: (train) => fareForTrain(route.transport, train, fares),
    liveDelays: {},
    today: taiwanDateString(0),
    seats: { outbound: null, return: null },
    recent: [],
  });
  if (!built.search || built.outbound.length === 0) return null;
  // 畫面那份若是離線快照，快照時間不屬於這次自己查的班次
  const rest: AssistantContext = { ...base };
  delete rest.snapshotAt;
  return {
    ...rest,
    transport: route.transport,
    search: { ...built.search, lookedUp: true },
    outbound: built.outbound,
    returnTrains: [],
  };
}
