/**
 * assistantNearby.ts — AI 乘車助理找「離我最近的站」的瀏覽器端（只被 lazy 的 RailAssistant 匯入）。
 *
 * 定位只在使用者在對話裡按「使用我目前的位置」之後才呼叫（權限已經是 granted 時直接定位）。
 * 最近的站用網站已經有的靜態站點資料在瀏覽器裡算：台鐵、高鐵站點檔，7 個捷運／輕軌系統的站點檔，
 * 公車站位檔（public/data/bus，只讀位置所在的地區）。YouBike 用單車分頁同一個 /api/youbike
 * （座標送到我們自己的函式，不送給模型；只回 1.5 公里內最近的一站）。
 * 回傳的 NearbyData 只有站名、路線名和四捨五入的距離，不含座標。
 * 座標不寫進任何儲存，也不進查詢紀錄：這裡直接呼叫瀏覽器定位，不經過 geo.ts 的
 * requestGeolocation（那個會把位置放進模組記憶體，之後的查詢紀錄會帶上），
 * 也不寫 saveLocation 的「記住的位置」。
 */
import { getNearestYouBike, getTHSRStations, getTRAStations, type Station } from './api';
import { getMetroStations, metroLineCodeOf, metroLineLabel, METRO_SYSTEMS } from './metro';
import { isGeoSupported, queryGeoPermission } from './geo';
import { busRegionsAt } from './busData';
import { NEARBY_MAX_M, nearestPoint, roundDistance, type LocateFailure, type NearbyData, type NearbyKind, type NearbyPlace, type NearbyPoint } from './assistantLocation';

export interface AssistantFix {
  lat: number;
  lon: number;
  accuracyM: number;
  at: Date;
}

/** 權限已經是 granted：不用再問，直接定位 */
export async function locationAlreadyAllowed(): Promise<boolean> {
  if (!isGeoSupported()) return false;
  return (await queryGeoPermission()) === 'granted';
}

/** 權限已經被拒（瀏覽器不會再跳詢問）；不支援 Permissions API 的瀏覽器回 false */
export async function locationBlocked(): Promise<LocateFailure | null> {
  if (!isGeoSupported()) return 'unsupported';
  return (await queryGeoPermission()) === 'denied' ? 'denied' : null;
}

/**
 * 定位一次；不接受舊的快取位置（按鈕的定位也是這樣）。
 * promptWaitMs：使用者遲遲不回答瀏覽器的詢問時，最多等多久就當作沒取得位置。
 */
export async function locateForAssistant(timeoutMs = 10_000, promptWaitMs = 60_000): Promise<{ ok: true; fix: AssistantFix } | { ok: false; reason: LocateFailure }> {
  if (!isGeoSupported()) return { ok: false, reason: 'unsupported' };
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: { ok: true; fix: AssistantFix } | { ok: false; reason: LocateFailure }) => {
      if (!settled) { settled = true; resolve(r); }
    };
    // 有些瀏覽器在使用者沒回應詢問時不會呼叫任何回呼，自己再設一個上限
    const guard = setTimeout(() => finish({ ok: false, reason: 'unavailable' }), timeoutMs + promptWaitMs);
    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          clearTimeout(guard);
          const { latitude: lat, longitude: lon, accuracy } = pos.coords;
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) return finish({ ok: false, reason: 'unavailable' });
          finish({ ok: true, fix: { lat, lon, accuracyM: Number.isFinite(accuracy) ? accuracy : 0, at: new Date() } });
        },
        (err) => {
          clearTimeout(guard);
          finish({ ok: false, reason: err?.code === 1 ? 'denied' : 'unavailable' });
        },
        { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 0 },
      );
    } catch {
      clearTimeout(guard);
      finish({ ok: false, reason: 'unavailable' });
    }
  });
}

const railPoints = (stations: Station[], zh: boolean): NearbyPoint[] =>
  stations.flatMap((s) => {
    const p = s.StationPosition;
    if (!p || typeof p.PositionLat !== 'number' || typeof p.PositionLon !== 'number') return [];
    // 「臺北-環島」是環島列車用的站代碼，跟臺北站同一個位置，不是給人找的站
    if (/環島/.test(s.StationName.Zh_tw ?? '')) return [];
    return [{ name: (zh ? s.StationName.Zh_tw : s.StationName.En) || s.StationName.Zh_tw, lat: p.PositionLat, lon: p.PositionLon }];
  });

/** 7 個系統的站，同系統同名的站（轉乘站在每條線各有一個 StationID）合成一個，路線名接在一起 */
async function metroPoints(zh: boolean): Promise<NearbyPoint[] | null> {
  const lists = await Promise.all(METRO_SYSTEMS.map((s) =>
    getMetroStations(s.code).then((stations) => ({ sys: s.code, stations })).catch(() => ({ sys: s.code, stations: [] }))));
  if (lists.every((l) => l.stations.length === 0)) return null;
  const byName = new Map<string, NearbyPoint & { lines: string[] }>();
  for (const { sys, stations } of lists) {
    for (const s of stations) {
      const p = s.StationPosition;
      if (!p || typeof p.PositionLat !== 'number' || typeof p.PositionLon !== 'number') continue;
      const name = (zh ? s.StationName.Zh_tw : s.StationName.En) || s.StationName.Zh_tw;
      if (!name) continue;
      const code = metroLineCodeOf(sys, s.StationID);
      const label = metroLineLabel(sys, code, zh);
      const key = `${sys}|${name}`;
      const entry = byName.get(key) ?? { name, lat: p.PositionLat, lon: p.PositionLon, lines: [] };
      if (label && label !== code && !entry.lines.includes(label)) entry.lines.push(label);
      byName.set(key, entry);
    }
  }
  return [...byName.values()].map(({ lines, ...p }) => ({ ...p, ...(lines.length && { line: lines.join(zh ? '、' : ', ') }) }));
}

async function busPoints(lat: number, lon: number, zh: boolean): Promise<NearbyPoint[] | null> {
  const regions = busRegionsAt(lat, lon);
  // 不在五個有公車資料的城市：沒有可以找的站位（算「範圍內沒有」，不是讀不到）
  if (!regions.length) return [];
  const { loadBusRegions } = await import('./busApi');
  const { network } = await loadBusRegions(regions.slice(0, 1));
  if (!network) return null;
  return network.places.map((p) => ({ name: (zh ? p.nameZh : p.nameEn) || p.nameZh, lat: p.lat, lon: p.lon }));
}

/**
 * 每一種最近的一個。某種資料讀不到就記在 failed，範圍內沒有就不列；
 * 一種失敗不影響其他種。
 */
export async function findNearby(fix: AssistantFix, kinds: readonly NearbyKind[], zh: boolean): Promise<NearbyData> {
  const { lat, lon } = fix;
  const searched = [...new Set(kinds)];
  const failed: NearbyKind[] = [];
  const places: NearbyPlace[] = [];
  await Promise.all(searched.map(async (kind) => {
    try {
      if (kind === 'bike') {
        const dock = await getNearestYouBike(lat, lon);
        if (dock && dock.distance <= NEARBY_MAX_M.bike) {
          places.push({
            kind,
            name: (zh ? dock.name : dock.nameEn) || dock.name,
            distanceM: roundDistance(dock.distance),
            ...(Number.isInteger(dock.bikes) && { bikes: dock.bikes }),
            ...(Number.isInteger(dock.docks) && { docks: dock.docks }),
          });
        }
        return;
      }
      const points = kind === 'train' ? railPoints(await getTRAStations(), zh)
        : kind === 'hsr' ? railPoints(await getTHSRStations(), zh)
        : kind === 'metro' ? await metroPoints(zh)
        : await busPoints(lat, lon, zh);
      if (points === null || (kind !== 'bus' && points.length === 0)) { failed.push(kind); return; }
      const best = nearestPoint(lat, lon, points, kind);
      if (best) places.push(best);
    } catch {
      failed.push(kind);
    }
  }));
  return {
    at: fix.at.toISOString(),
    accuracyM: roundDistance(fix.accuracyM),
    searched,
    failed,
    places: searched.flatMap((k) => places.filter((p) => p.kind === k)),
  };
}
