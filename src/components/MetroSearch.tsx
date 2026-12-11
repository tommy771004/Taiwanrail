import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Search, MapPin, ArrowRight, ArrowRightLeft, ChevronRight, TramFront, Clock, Navigation, LocateFixed, AlertCircle, X, ChevronDown, Copy, Check, Pin, Mic, Bike, CalendarPlus, Bus, Plane, Car, Map as MapIcon, ExternalLink } from 'lucide-react';
import { getMetroStations, getMetroODFare, getMetroS2STravelTime, computeSameLineJourney, METRO_SYSTEMS, MetroStation, MetroFare, SameLineJourney, getMetroLiveBoard, MetroLiveBoard, MetroDeparture, buildMetroDepartures, keepRingContinuations, metroTrainTypeLabel, getMetroFrequency, metroHeadwayAt, metroLineOwner, metroPartnerSystem, MetroRoute, getMetroLineTransfer, computeMetroRoute, getMetroLivePosition, MetroLivePosition, addMinutesToHHMM, getMetroStationTransfer, getMetroStationPlatform, METRO_TRANSFER_FALLBACK_SEC, getMetroAlert, MetroAlert, MetroRouteDeparture, buildMetroRouteDepartures, MetroStationTransferInfo, MetroTransferEdge, metroLineLabel, groupMetroStationsByLine, metroLineCodeOf, metroLineColor, metroLineInkColor, getMetroStationDetail, MetroStationDetail, BiName, biName } from '../lib/metro';
import { getNearbyBusStops, getNearestYouBike } from '../lib/api';
import { compareMetroStationIds, type MetroLineTimes, type MetroPlatform } from '../lib/metro';
import { boardStrip as buildBoardStrip, buildBoardLine, buildLinePatterns, buildLineShape, isRingLine, lineTrains, ringStopOrder, minutesUntil, taipeiClock, type BoardDir, type LineShape } from '../lib/metroBoard';
import MetroArrivalsBoard, { LivePill, type ArrivalsBoardLine, type ArrivalsBoardStrip } from './MetroArrivalsBoard';
import { getMetroCrowdTable, type MetroCrowdTable } from '../lib/metroCrowd';
import MetroLineMap, { type LineMapLine } from './MetroLineMap';
import MetroDepartureSheet from './MetroDepartureSheet';
import RefreshButton from './RefreshButton';
import YouBikeCard, { YouBikeSideTabs, type YouBikeCardState, type YouBikeSide } from './YouBikeCard';
import NearbyBusRoutes from './NearbyBusRoutes';
import type { BusStation } from '../lib/api';

/** Per-interchange-station summary for the stop-timeline "轉乘" tag. */
interface InterchangeInfo { lines: Set<string>; sec: number; desc: string }
import { getCurrentGeo, requestGeolocation, getGeoPref, haversineKm, getCachedNearest, setCachedNearest, getSavedLocation, saveLocation, isGeoSupported } from '../lib/geo';
import { createPortal } from 'react-dom';
import JourneyProgressBar from './JourneyProgressBar';
import StationFootfallBadge from './StationFootfallBadge';
import { logQuery } from '../lib/queryLogger';
import { useQueryThrottle } from '../hooks/useQueryThrottle';
import { serviceDateForStationTime } from '../lib/stationFootfall';
import { taiwanDateString } from '../lib/taiwanDate';
import type { IpLocation } from '../lib/ipLocation';
import type { MetroAssistantData, MetroAssistantDirection } from '../lib/metroAssistant';

interface MetroSearchProps {
  language: string;
  geoCoords?: { lat: number; lon: number } | null;
  /** Device network (IP) location from App: the last-resort origin when nothing better exists. */
  ipLocation?: IpLocation | null;
  onResultsActiveChange?: (active: boolean) => void;
  /** Fired when a search is initiated (used to collapse the search card). */
  onSearch?: () => void;
  /**
   * AI 乘車助理：MetroSearch 在這裡放一個函式，App 在使用者發問時呼叫，
   * 拿到「當下」畫面上的到站看板或站到站結果（只讀，不另外抓資料）。卸載時清成 null。
   */
  assistantSource?: { current: (() => MetroAssistantData | null) | null };
}

function findNearestMetro(lat: number, lon: number, stations: MetroStation[], maxKm = 50): MetroStation | null {
  let best: MetroStation | null = null;
  let bestDist = Infinity;
  for (const s of stations) {
    const p = s.StationPosition;
    if (!p || typeof p.PositionLat !== 'number' || typeof p.PositionLon !== 'number') continue;
    const d = haversineKm(lat, lon, p.PositionLat, p.PositionLon);
    if (d < bestDist) {
      bestDist = d;
      best = s;
    }
  }
  return bestDist <= maxKm ? best : null;
}

/** Nearest station over all 7 systems; a system whose station list fails is skipped. */
async function findNearestMetroAnySystem(lat: number, lon: number): Promise<{ sys: string; station: MetroStation; meters: number } | null> {
  const allSystemsStations = await Promise.all(
    METRO_SYSTEMS.map(s => getMetroStations(s.code)
      .then(res => ({ code: s.code, stations: res }))
      .catch(err => {
        console.warn(`Failed to fetch metro stations for ${s.code}`, err);
        return { code: s.code, stations: [] as MetroStation[] };
      })
    )
  );
  let best: { sys: string; station: MetroStation; meters: number } | null = null;
  for (const { code, stations } of allSystemsStations) {
    const nearest = findNearestMetro(lat, lon, stations);
    const p = nearest?.StationPosition;
    if (!nearest || !p || typeof p.PositionLat !== 'number' || typeof p.PositionLon !== 'number') continue;
    const meters = Math.round(haversineKm(lat, lon, p.PositionLat, p.PositionLon) * 1000);
    if (!best || meters < best.meters) best = { sys: code, station: nearest, meters };
  }
  return best;
}

/** A station saved on the arrivals board; matched by name so every line at an interchange counts. */
interface FavStation {
  system: string;
  stationId: string;
  nameZh: string;
  nameEn: string;
}

/** Live + static inputs of the arrivals board, refreshed by the board's poller. */
interface BoardFeed {
  live: MetroLiveBoard[];
  timetables: Record<string, any[]>;
  platforms: MetroPlatform[];
  positions: MetroLivePosition[];
  alerts: MetroAlert[];
  updatedAt: Date | null;
  loading: boolean;
}

const EMPTY_BOARD_FEED: BoardFeed = { live: [], timetables: {}, platforms: [], positions: [], alerts: [], updatedAt: null, loading: false };

/** LiveBoard is cached client-side for 1 min (api.ts getCacheTTL), so polling faster only re-reads the cache. */
const BOARD_POLL_MS = 60_000;
/**
 * How long a board station must stay on screen before it is logged. Auto-location can show
 * the cached station and swap in the live fix a moment later; only the settled one counts.
 */
const BOARD_LOG_SETTLE_MS = 2_000;

interface PinnedRoute {
  id: string;
  system: string;
  originId: string;
  originNameZh: string;
  originNameEn: string;
  destId: string;
  destNameZh: string;
  destNameEn: string;
}

export default function MetroSearch({ language, geoCoords, ipLocation = null, onResultsActiveChange, onSearch, assistantSource }: MetroSearchProps) {
  const zh = language === 'zh-TW';
  const L = (z: string, e: string) => (zh ? z : e);
  const metroFootfallBaseDate = taiwanDateString();
  const { throttled: queryThrottled, tryConsume: tryConsumeQuery, message: queryThrottleMessage } =
    useQueryThrottle();

  const [pinnedRoutes, setPinnedRoutes] = useState<PinnedRoute[]>(() => {
    try {
      const saved = localStorage.getItem('metro_pinned_routes');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [copiedPrimary, setCopiedPrimary] = useState(false);
  const [copiedOtherLabel, setCopiedOtherLabel] = useState<string | null>(null);

  const savePinnedRoutes = (routes: PinnedRoute[]) => {
    setPinnedRoutes(routes);
    try {
      localStorage.setItem('metro_pinned_routes', JSON.stringify(routes));
    } catch (e) {
      console.error('Failed to save pinned routes', e);
    }
  };

  const [system, setSystem] = useState(METRO_SYSTEMS[0].code);
  const [stations, setStations] = useState<MetroStation[]>([]);
  const [originId, setOriginId] = useState('');
  const [destId, setDestId] = useState('');
  
  const [loading, setLoading] = useState(false);
  const [fares, setFares] = useState<MetroFare[] | null>(null);
  const [journey, setJourney] = useState<SameLineJourney | null>(null);
  const [departures, setDepartures] = useState<MetroDeparture[]>([]);
  const [route, setRoute] = useState<MetroRoute | null>(null);
  /**
   * Searched stations with no S2STravelTime segment at all — typically a newly opened one
   * (淡水信義線 R01 廣慈/奉天宮) the TDX dataset hasn't caught up with. Without segments no
   * route or travel time can be computed, which is different from "no in-system route".
   */
  const [stationsWithoutTimes, setStationsWithoutTimes] = useState<string[]>([]);
  const [routeDepartures, setRouteDepartures] = useState<MetroRouteDeparture[]>([]);
  /** Lines of the searched trip whose stations have no timetable file (文湖線, 台中捷運). */
  const [untimedLineIds, setUntimedLineIds] = useState<string[]>([]);
  /** Published headways of those lines (TDX Frequency rows). */
  const [untimedFrequency, setUntimedFrequency] = useState<any[]>([]);
  const [routeVisibleCount, setRouteVisibleCount] = useState(8);
  const [expandedRouteDep, setExpandedRouteDep] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(10);
  // Full per-station transfer reference for the tap-to-open transfer popup.
  const [stationTransferDetails, setStationTransferDetails] = useState<MetroStationTransferInfo[]>([]);
  const [lineTransferEdges, setLineTransferEdges] = useState<MetroTransferEdge[]>([]);
  const [transferPopup, setTransferPopup] = useState<{ stationId: string; stationName: string } | null>(null);
  const [resultsMount, setResultsMount] = useState<HTMLElement | null>(null);
  const [liveBoard, setLiveBoard] = useState<MetroLiveBoard[]>([]);
  const [expandedDeparture, setExpandedDeparture] = useState<string | null>(null);
  const [metroYoubike, setMetroYoubike] = useState<Record<string, YouBikeCardState>>({});
  const [metroNearbyBuses, setMetroNearbyBuses] = useState<Record<string, { loading: boolean, stations: BusStation[], error?: string }>>({});
  const [metroDetailTab, setMetroDetailTab] = useState<'stops' | 'bus' | 'youbike'>('stops');
  // Bus and YouBike tabs both open on the arrival station.
  const [metroActiveBusStation, setMetroActiveBusStation] = useState<'origin' | 'dest'>('dest');
  // YouBike tab shows one station at a time; 到站 first.
  const [metroYoubikeSide, setMetroYoubikeSide] = useState<YouBikeSide>('dest');
  const [selectedMetroBusStationId, setSelectedMetroBusStationId] = useState<string | null>(null);
  const [isMetroBusDropdownOpen, setIsMetroBusDropdownOpen] = useState(false);
  // Station amenities (interior maps, bike/parking/bus/airport hand-offs) for the open transfer popup.
  const [popupDetail, setPopupDetail] = useState<MetroStationDetail | null>(null);

  // Whichever detail card (direct departure or transfer-route run) is expanded.
  const detailCardKey = expandedDeparture ?? expandedRouteDep;

  // lineId → official line name, derived from the active system's LineTransfer data.
  const lineNameMap = useMemo(() => {
    const m = new Map<string, BiName>();
    for (const e of lineTransferEdges) {
      if (e.fromLineId && (e.fromLineName?.Zh_tw || e.fromLineName?.En)) m.set(e.fromLineId, e.fromLineName);
      if (e.toLineId && (e.toLineName?.Zh_tw || e.toLineName?.En)) m.set(e.toLineId, e.toLineName);
    }
    return m;
  }, [lineTransferEdges]);

  const originStation = useMemo(() => stations.find(s => s.StationID === originId), [stations, originId]);
  const destStation = useMemo(() => stations.find(s => s.StationID === destId), [stations, destId]);

  /** Badge/chip text for a line or operator code — full name, never the raw code. */
  const lineLabel = (code: string) => metroLineLabel(metroLineOwner(system, code), code, zh, lineNameMap);

  /**
   * Line identity (code, colour, readable ink) for a run of stops. S2STravelTime
   * station ids are line-scoped (台北車站 is BL12 on 板南線 but R10 on 淡水信義線),
   * so a leg's own stops name its line. Result cards are coloured by the line
   * actually ridden, never by the origin station, which at an interchange
   * belongs to several lines. App chrome (buttons, tabs) stays cyan.
   */
  const lineStyleOf = (stopIds?: string[]) => {
    const code = metroLineCodeOf(system, stopIds?.[1] ?? stopIds?.[0] ?? '');
    const owner = metroLineOwner(system, code);
    return { code, color: metroLineColor(owner, code), ink: metroLineInkColor(owner, code) };
  };

  /** Every line serving a station, found by name (an interchange has one StationID per line). */
  const stationLineCodes = (s?: MetroStation): string[] => {
    if (!s) return [];
    const codes = stations
      .filter((x) => x.StationName.Zh_tw === s.StationName.Zh_tw)
      .map((x) => metroLineCodeOf(system, x.StationID))
      .filter(Boolean);
    return Array.from(new Set<string>(codes));
  };

  const renderStationLineDots = (s: MetroStation | undefined, align: 'start' | 'end') => {
    const codes = stationLineCodes(s);
    if (codes.length === 0) return null;
    return (
      <span className={`mt-1.5 flex gap-1 ${align === 'end' ? 'justify-end' : ''}`}>
        {codes.map((c) => (
          <span key={c} title={lineLabel(c)} className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: metroLineColor(system, c) }} />
        ))}
        <span className="sr-only">{codes.map((c) => lineLabel(c)).join('、')}</span>
      </span>
    );
  };

  const renderMetroFootfall = (stationName: string, stationTime: string, serviceStartTime: string) => {
    if (system !== 'TRTC' || !stationTime || !serviceStartTime) return null;
    return (
      <StationFootfallBadge
        mode="metro-trtc"
        stationName={stationName}
        date={serviceDateForStationTime(metroFootfallBaseDate, serviceStartTime, stationTime)}
        time={stationTime}
        language={language}
        className="mt-0.5"
      />
    );
  };

  // Load per-station amenities when the transfer popup opens.
  useEffect(() => {
    if (!transferPopup) { setPopupDetail(null); return; }
    let active = true;
    setPopupDetail(null);
    getMetroStationDetail(system)
      .then(m => { if (active) setPopupDetail(m.get(transferPopup.stationId) ?? null); })
      .catch(() => {});
    return () => { active = false; };
  }, [transferPopup, system]);

  // `manual` = the rider pressed refresh: flag the card as loading (spins its icon)
  // while keeping the last reading on screen.
  const fetchMetroYouBike = async (stationId: string, lat: number, lon: number, manual = false) => {
    if (!stationId) return;
    setMetroYoubike(prev => (prev[stationId]?.data && !manual ? prev : { ...prev, [stationId]: { loading: true, data: prev[stationId]?.data ?? null } }));
    try {
      const data = await getNearestYouBike(lat, lon);
      setMetroYoubike(prev => ({ ...prev, [stationId]: { loading: false, data } }));
    } catch {
      // A failed lookup keeps the last good reading; with none, the card says "unavailable".
      setMetroYoubike(prev => ({ ...prev, [stationId]: { loading: false, data: prev[stationId]?.data ?? null, error: !prev[stationId]?.data } }));
    }
  };

  const fetchMetroNearbyBuses = async (stationId: string, stationName: string, force: boolean = false) => {
    if (!stationId) return;
    if (!force && (metroNearbyBuses[stationId]?.stations.length > 0 || metroNearbyBuses[stationId]?.loading)) return;

    // A refresh keeps the current list on screen; only its icon spins.
    setMetroNearbyBuses(prev => ({
      ...prev,
      [stationId]: { loading: true, stations: force ? (prev[stationId]?.stations ?? []) : [] }
    }));

    try {
      const station = stations.find(s => s.StationID === stationId);
      const lat = station?.StationPosition?.PositionLat;
      const lon = station?.StationPosition?.PositionLon;

      // 沒有座標就是沒有資料，不能拿別的地點代替。
      const data = lat && lon ? await getNearbyBusStops(lat, lon, force) : [];
      setMetroNearbyBuses(prev => ({
        ...prev,
        [stationId]: { loading: false, stations: data }
      }));
    } catch (err: any) {
      console.error("Error fetching nearby buses", err);
      setMetroNearbyBuses(prev => ({
        ...prev,
        [stationId]: { loading: false, stations: [], error: err.message || "Failed to fetch" }
      }));
    }
  };

  // Reset detail tab when expanded card changes
  useEffect(() => {
    setMetroDetailTab('stops');
    setMetroActiveBusStation('dest');
    setMetroYoubikeSide('dest');
    setSelectedMetroBusStationId(null);
    setIsMetroBusDropdownOpen(false);
  }, [detailCardKey]);

  const loadMetroYouBike = (station: MetroStation | null | undefined, manual = false) => {
    if (!station?.StationID) return;
    const lat = station.StationPosition?.PositionLat;
    const lon = station.StationPosition?.PositionLon;
    // Without the station's own position there is nothing honest to look up
    // (a default coordinate would return some other station's dock).
    if (typeof lat !== 'number' || typeof lon !== 'number') {
      setMetroYoubike(prev => ({ ...prev, [station.StationID]: { loading: false, data: null, error: true } }));
      return;
    }
    fetchMetroYouBike(station.StationID, lat, lon, manual);
  };

  // Trigger fetching when the YouBike tab opens or switches between 起站 / 到站
  useEffect(() => {
    if (detailCardKey && metroDetailTab === 'youbike') {
      loadMetroYouBike(metroYoubikeSide === 'origin' ? originStation : destStation);
    }
  }, [detailCardKey, metroDetailTab, metroYoubikeSide, originStation, destStation]);

  // Trigger fetching when tab changes to 'bus' or active bus station changes
  useEffect(() => {
    if (detailCardKey && metroDetailTab === 'bus') {
      const currentStation = metroActiveBusStation === 'origin' ? originStation : destStation;
      if (currentStation?.StationID) {
        const name = currentStation.StationName?.Zh_tw || '';
        fetchMetroNearbyBuses(currentStation.StationID, name);
        setSelectedMetroBusStationId(null);
      }
    }
  }, [detailCardKey, metroDetailTab, metroActiveBusStation, originStation, destStation]);

  // Single YouBike Card Renderer for Metro
  const renderMetroYouBikeCard = (stationId: string, roleLabel: string) => {
    const st = stations.find(s => s.StationID === stationId);
    const lat = st?.StationPosition?.PositionLat;
    const lon = st?.StationPosition?.PositionLon;
    return (
      <YouBikeCard
        key={stationId}
        roleLabel={roleLabel}
        stationName={zh ? (st?.StationName?.Zh_tw || '') : (st?.StationName?.En || '')}
        stationPos={typeof lat === 'number' && typeof lon === 'number' ? { lat, lon } : null}
        state={metroYoubike[stationId]}
        onRefresh={() => loadMetroYouBike(st, true)}
        zh={zh}
      />
    );
  };

  // Shared tab bar for Metro detail cards (direct departures & transfer routes)
  const METRO_DETAIL_TABS = [
    { id: 'stops', Icon: Clock, zhLabel: '停靠資訊', enLabel: 'Stop Info', activeCls: 'bg-cyan-50 dark:bg-cyan-500/10 text-cyan-700 dark:text-cyan-300' },
    { id: 'bus', Icon: MapPin, zhLabel: '轉乘公車', enLabel: 'Nearby Bus Info', activeCls: 'bg-cyan-50 dark:bg-cyan-500/10 text-cyan-700 dark:text-cyan-300' },
    { id: 'youbike', Icon: Bike, zhLabel: 'YouBike', enLabel: 'Nearby YouBike', activeCls: 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300' },
  ] as const;
  const renderMetroDetailTabBar = () => (
    <div className="flex mb-1 gap-2 overflow-x-auto [scrollbar-width:none]">
      {METRO_DETAIL_TABS.map(({ id, Icon, zhLabel, enLabel, activeCls }) => (
        <button
          key={id}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMetroDetailTab(id);
          }}
          className={`h-9 px-3.5 rounded-full text-[13px] font-black transition-colors flex items-center gap-1.5 shrink-0 ${
            metroDetailTab === id
              ? activeCls
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          <Icon className="w-4 h-4" />
          <span>{zh ? zhLabel : enLabel}</span>
        </button>
      ))}
    </div>
  );

  // YouBike tab — 起站 / 到站 switch, nearest YouBike for one station at a time
  const renderMetroYouBikeTab = () => (
    <div className="flex flex-col gap-4 animate-in fade-in duration-300 pb-4">
      <YouBikeSideTabs
        side={metroYoubikeSide}
        onChange={setMetroYoubikeSide}
        originName={(zh ? originStation?.StationName?.Zh_tw : originStation?.StationName?.En) || ''}
        destName={(zh ? destStation?.StationName?.Zh_tw : destStation?.StationName?.En) || ''}
        zh={zh}
      />
      {metroYoubikeSide === 'origin'
        ? renderMetroYouBikeCard(originId, zh ? '起點站' : 'Origin')
        : renderMetroYouBikeCard(destId, zh ? '終點站' : 'Destination')}
    </div>
  );

  // Bus tab — origin/destination selector + nearby bus stops with live-style ETAs
  const renderMetroBusTab = () => (
    <div className="flex flex-col gap-6 animate-in fade-in duration-300">
      {/* Selector for Origin or Destination station */}
      <div className="flex gap-4">
        <button
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMetroActiveBusStation('origin');
          }}
          className={`flex-1 py-3 px-4 rounded-xl border font-bold text-sm transition-all flex flex-col items-center gap-1 ${
            metroActiveBusStation === 'origin'
              ? 'bg-cyan-50 dark:bg-cyan-950/40 border-cyan-500 text-cyan-600 dark:text-cyan-400 shadow-md'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800'
          }`}
        >
          <span className="text-[10px] uppercase tracking-wider opacity-60">
            {zh ? '起點站' : 'Origin'}
          </span>
          <span className="text-sm sm:text-base flex items-center gap-1.5 font-black">
            <MapPin className="w-3.5 h-3.5 shrink-0" />
            {originStation?.StationName?.Zh_tw || originId}
          </span>
        </button>

        <button
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMetroActiveBusStation('dest');
          }}
          className={`flex-1 py-3 px-4 rounded-xl border font-bold text-sm transition-all flex flex-col items-center gap-1 ${
            metroActiveBusStation === 'dest'
              ? 'bg-cyan-50 dark:bg-cyan-950/40 border-cyan-500 text-cyan-600 dark:text-cyan-400 shadow-md'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800'
          }`}
        >
          <span className="text-[10px] uppercase tracking-wider opacity-60">
            {zh ? '終點站' : 'Destination'}
          </span>
          <span className="text-sm sm:text-base flex items-center gap-1.5 font-black">
            <MapPin className="w-3.5 h-3.5 shrink-0" />
            {destStation?.StationName?.Zh_tw || destId}
          </span>
        </button>
      </div>

      {/* Bus Stops Content */}
      {(() => {
        const currentStation = metroActiveBusStation === 'origin' ? originStation : destStation;
        const currentStationId = currentStation?.StationID;
        if (!currentStationId) return null;
        const busInfo = metroNearbyBuses[currentStationId];

        if (!busInfo || (busInfo.loading && busInfo.stations.length === 0)) {
          return (
            <div className="py-12 min-h-[300px] flex flex-col items-center justify-center gap-4 text-slate-500">
              <div className="w-8 h-8 border-4 border-cyan-500/20 border-t-cyan-500 rounded-full animate-spin"></div>
              <span className="text-xs font-black uppercase tracking-widest text-slate-400 dark:text-slate-500">
                {zh ? '正在搜尋周邊公車站...' : 'Searching Nearby Bus Stops...'}
              </span>
            </div>
          );
        }

        if (busInfo.error) {
          return (
            <div className="py-12 min-h-[300px] flex items-center justify-center">
              <div className="text-center bg-red-500/10 rounded-2xl border border-red-500/20 text-red-400 px-6 py-4 w-full">
                <p className="font-bold text-sm">{zh ? '無法載入公車資訊' : 'Unable to load bus info'}</p>
                <p className="text-xs opacity-80 mt-1">{busInfo.error}</p>
              </div>
            </div>
          );
        }

        const list = busInfo.stations;
        if (!list || list.length === 0) {
          return (
            <div className="py-12 min-h-[200px] flex items-center justify-center">
              <div className="text-center bg-slate-50 dark:bg-slate-800/30 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 px-6 py-4 w-full">
                <p className="text-slate-400 dark:text-slate-500 font-bold uppercase text-xs tracking-wider">
                  {zh ? '周邊 500 公尺內無公車站資訊' : 'No Nearby Bus Stops Within 500m'}
                </p>
              </div>
            </div>
          );
        }

        const currentSelId = selectedMetroBusStationId || list[0].StationID;
        const sBusStation = list.find((s: BusStation) => s.StationID === currentSelId) || list[0];

        return (
          <div className="flex flex-col gap-4 animate-in fade-in duration-300 pr-1 pb-4">
            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-700/50 rounded-2xl flex flex-col overflow-hidden shadow-sm">
              {/* Header */}
              <div className="flex justify-between items-center p-4 border-b border-slate-100 dark:border-slate-700/50">
                <h3 className="font-bold text-slate-800 dark:text-slate-200 text-sm sm:text-base">{zh ? '附近公車站牌' : 'Nearby Bus Stops'}</h3>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400 dark:text-slate-500 text-xs font-medium">
                    {zh ? '停靠路線・不含到站時間' : 'Routes served · no arrival times'}
                  </span>
                  <RefreshButton
                    onRefresh={() => fetchMetroNearbyBuses(currentStationId, currentStation?.StationName?.Zh_tw || '', true)}
                    refreshing={busInfo.loading}
                    label={zh ? '重新整理公車站牌' : 'Refresh bus stops'}
                    className="-my-1.5 -mr-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 dark:text-slate-500 dark:hover:text-slate-200 dark:hover:bg-slate-700/60"
                  />
                </div>
              </div>

              {/* Station Info with custom Dropdown */}
              <div className="flex justify-between items-center p-4 relative">
                <div className="relative">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsMetroBusDropdownOpen(!isMetroBusDropdownOpen);
                    }}
                    className="font-bold text-slate-700 dark:text-slate-200 text-base sm:text-lg flex items-center gap-2 hover:text-cyan-600 dark:hover:text-cyan-400 transition-colors"
                  >
                    <span>{sBusStation.StationName.Zh_tw}</span>
                    <ChevronDown className="w-5 h-5 text-slate-400" />
                  </button>

                  {/* Dropdown Menu */}
                  {isMetroBusDropdownOpen && (
                    <div className="absolute left-0 mt-2 w-64 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl z-50 overflow-hidden py-1 animate-in fade-in slide-in-from-top-1 duration-150">
                      {list.map((s: BusStation) => (
                        <button
                          key={s.StationID}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedMetroBusStationId(s.StationID);
                            setIsMetroBusDropdownOpen(false);
                          }}
                          className={`w-full text-left px-4 py-2 text-sm hover:bg-slate-100 dark:hover:bg-slate-700/50 transition-colors ${
                            s.StationID === sBusStation.StationID ? 'text-cyan-500 font-bold bg-cyan-500/5' : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <div className="flex justify-between items-center">
                            <span>{s.StationName.Zh_tw}</span>
                            {s.Distance !== undefined && (
                              <span className="text-xs text-slate-400 dark:text-slate-500">{Math.round(s.Distance)}m</span>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-3 text-slate-400 dark:text-slate-500 text-sm">
                  <span>{sBusStation.Distance !== undefined ? `${Math.round(sBusStation.Distance)}m` : ''}</span>
                </div>
              </div>

              {/* Routes: favourites pinned first; 更多公車路線 lists other nearby stops' routes */}
              <NearbyBusRoutes
                stations={list}
                selected={sBusStation}
                onSelectStation={setSelectedMetroBusStationId}
                zh={zh}
                accentClass="text-cyan-600 hover:text-cyan-700 dark:text-cyan-400 dark:hover:text-cyan-300"
                compact
              />
            </div>
          </div>
        );
      })()}
    </div>
  );

  const [loadingLiveBoard, setLoadingLiveBoard] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [livePositions, setLivePositions] = useState<MetroLivePosition[]>([]);
  const [interchangeInfo, setInterchangeInfo] = useState<Map<string, InterchangeInfo>>(new Map());
  const [originPlatform, setOriginPlatform] = useState('');
  const [alerts, setAlerts] = useState<MetroAlert[]>([]);

  // Modals
  const [pickerType, setPickerType] = useState<'origin' | 'dest' | null>(null);
  const [modalSystem, setModalSystem] = useState(system);
  const [modalStations, setModalStations] = useState<MetroStation[]>([]);
  const [modalSearch, setModalSearch] = useState('');
  /** Line filter inside the picker; '' = show every line, grouped. */
  const [modalLine, setModalLine] = useState('');
  const [isListening, setIsListening] = useState(false);
  const hasInitialized = useRef(false);
  const userPickedOriginRef = useRef(false);
  /** The current origin was only pre-filled from the IP location (logged as `board:<SYS>:ip`). */
  const originFromIpRef = useRef(false);

  useEffect(() => {
    setResultsMount(document.getElementById('metro-results-mount'));
  }, []);

  // ---- 到站看板 (arrivals board) ----
  // The board shows the current origin station: auto-located on load when location is
  // already granted, else the station last located (localStorage), or whatever the
  // rider picked / saved.
  const [metroMode, setMetroModeState] = useState<'board' | 'od'>(() => {
    try { return localStorage.getItem('metro_mode') === 'od' ? 'od' : 'board'; } catch { return 'board'; }
  });
  const setMetroMode = (m: 'board' | 'od') => {
    setMetroModeState(m);
    setError(null); // an error from one mode (e.g. 「請選擇起點與終點」) means nothing in the other
    try { localStorage.setItem('metro_mode', m); } catch { /* storage unavailable: mode just isn't remembered */ }
  };
  const [boardLine, setBoardLine] = useState('');
  /** Distance to the auto-located origin; null once the rider chose a station themselves. */
  const [nearestMeters, setNearestMeters] = useState<number | null>(null);
  const [favStations, setFavStations] = useState<FavStation[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('metro_fav_stations') || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch { return []; }
  });
  const saveFavStations = (list: FavStation[]) => {
    setFavStations(list);
    try { localStorage.setItem('metro_fav_stations', JSON.stringify(list)); } catch { /* not persisted */ }
  };
  const [boardFeed, setBoardFeed] = useState<BoardFeed>(EMPTY_BOARD_FEED);
  // Typical crowding by hour (historical ridership, 台北捷運 + 環狀線 only): one ~17KB static file per page load.
  const [crowdTable, setCrowdTable] = useState<MetroCrowdTable | null>(null);
  useEffect(() => {
    if (metroMode !== 'board' || crowdTable) return;
    let active = true;
    getMetroCrowdTable().then((t) => { if (active) setCrowdTable(t); });
    return () => { active = false; };
  }, [metroMode, crowdTable]);
  /** Taipei minutes-of-day + weekday; drives the board's countdowns and the results' 「約 N 分後發車」. */
  const [taipeiNow, setTaipeiNow] = useState(() => taipeiClock());
  useEffect(() => {
    const timer = setInterval(() => setTaipeiNow(taipeiClock()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const lineGroups = useMemo(() => groupMetroStationsByLine(system, stations), [system, stations]);
  /** The board station on every line that serves it (台北車站 → R10 on 淡水信義線, BL12 on 板南線). */
  const boardEntries = useMemo(() => {
    const nameZh = originStation?.StationName.Zh_tw;
    if (!nameZh) return [];
    return lineGroups
      .map((g) => ({ g, st: g.stations.find((s) => s.StationName.Zh_tw === nameZh) }))
      .filter((e): e is { g: typeof lineGroups[number]; st: MetroStation } => Boolean(e.st));
  }, [lineGroups, originStation]);
  const boardIdsKey = boardEntries.map((e) => e.st.StationID).join(',');
  const stationNameById = useMemo(
    () => Object.fromEntries(stations.map((s) => [s.StationID, s.StationName])) as Record<string, BiName>,
    [stations],
  );

  // S2STravelTime (static snapshot) is where branches come from: 中和新蘆線 is two service
  // patterns, 迴龍↔南勢角 and 蘆洲↔南勢角. StationID order alone chains 迴龍 onto 三重國小.
  const [boardS2S, setBoardS2S] = useState<{ system: string; lines: MetroLineTimes[] } | null>(null);
  useEffect(() => {
    if (metroMode !== 'board') return;
    let active = true;
    getMetroS2STravelTime(system)
      .then((lines) => { if (active) setBoardS2S({ system, lines }); })
      .catch(() => { if (active) setBoardS2S({ system, lines: [] }); });
    return () => { active = false; };
  }, [metroMode, system]);

  /** Per line: its service patterns, the main line to draw and the branches hanging off it. */
  const lineShapes = useMemo(() => {
    const s2s = boardS2S?.system === system ? boardS2S.lines : [];
    const byCode = buildLinePatterns(s2s, (id) => metroLineCodeOf(system, id), (a, b) => compareMetroStationIds(system, a, b));
    const out = new Map<string, LineShape>();
    const codeOf = (id: string) => metroLineCodeOf(system, id);
    for (const g of lineGroups) {
      const ring = isRingLine(s2s, g.code, codeOf) ? ringStopOrder(s2s, g.code, codeOf) : [];
      out.set(g.code, ring.length > 0
        ? { patterns: [ring], main: ring, branches: [] }
        : buildLineShape(byCode.get(g.code) ?? [], g.stations.map((st) => st.StationID)));
    }
    return out;
  }, [boardS2S, system, lineGroups]);
  const isRing = (code: string) => isRingLine(
    boardS2S?.system === system ? boardS2S.lines : [], code, (id) => metroLineCodeOf(system, id));

  useEffect(() => {
    if (metroMode !== 'board' || !boardIdsKey) return;
    let active = true;
    const ids = boardIdsKey.split(',');
    setBoardFeed((f) => ({ ...f, live: [], loading: true }));

    // Static inputs load once per station; every poll awaits the same promise so the
    // first render already has the timetable to fall back on.
    const staticLoad = Promise.all([
      Promise.all(ids.map((id) =>
        fetch(`/data/metro_${system}/${id}.json`).then((r) => (r.ok ? r.json() : [])).catch(() => []))),
      getMetroStationPlatform(system).catch(() => [] as MetroPlatform[]),
    ]);

    const poll = async () => {
      const [[tables, platforms], live, positions, boardAlerts] = await Promise.all([
        staticLoad,
        getMetroLiveBoard(system, ids).catch(() => [] as MetroLiveBoard[]),
        getMetroLivePosition(system).catch(() => [] as MetroLivePosition[]),
        getMetroAlert(system).catch(() => [] as MetroAlert[]),
      ]);
      if (!active) return;
      setBoardFeed((f) => ({
        // Station ids repeat across systems (TRTC R10 ≠ KRTC R10), so timetables key on both.
        timetables: {
          ...f.timetables,
          ...Object.fromEntries(ids.map((id, k) => [`${system}:${id}`, Array.isArray(tables[k]) ? tables[k] : []])),
        },
        platforms,
        live,
        positions,
        alerts: boardAlerts,
        updatedAt: live.length > 0 ? new Date() : f.updatedAt,
        loading: false,
      }));
      setTaipeiNow(taipeiClock());
    };
    poll();
    const pollTimer = setInterval(() => { if (document.visibilityState === 'visible') poll(); }, BOARD_POLL_MS);
    return () => { active = false; clearInterval(pollTimer); };
  }, [metroMode, system, boardIdsKey]);

  // 到站看板 analytics: one query log per board station the rider lands on — never per poll.
  // No destination; activeFilter `board:<system>`, suffixed `:auto` when the station came from
  // auto-location rather than the rider (pick, saved station or the locate button), or `:ip`
  // when it was only pre-filled from the device's network (IP) location.
  // /api/log also dedupes the same session + station per Taipei day.
  const loggedBoardRef = useRef('');
  useEffect(() => {
    if (metroMode !== 'board' || !originStation || !boardIdsKey) return;
    const key = `${system}:${originStation.StationID}`;
    if (loggedBoardRef.current === key) return;
    const timer = setTimeout(() => {
      loggedBoardRef.current = key;
      logQuery({
        transportType: 'metro',
        originStationId: originStation.StationID,
        originStationName: (zh ? originStation.StationName.Zh_tw : originStation.StationName.En) || originStation.StationID,
        queryDate: taiwanDateString(),
        activeFilter: `board:${system}${userPickedOriginRef.current ? '' : originFromIpRef.current ? ':ip' : ':auto'}`,
        resultCount: boardIdsKey.split(',').length,
      });
    }, BOARD_LOG_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [metroMode, system, originStation, boardIdsKey]);

  const boardLines: ArrivalsBoardLine[] = useMemo(() => boardEntries.map(({ g, st }) => ({
    code: g.code,
    stationId: st.StationID,
    label: metroLineLabel(system, g.code, zh, lineNameMap),
    color: metroLineColor(system, g.code),
    ink: metroLineInkColor(system, g.code),
    directions: buildBoardLine({
      stationId: st.StationID,
      patterns: lineShapes.get(g.code)?.patterns ?? [g.stations.map((s) => s.StationID)],
      ring: isRing(g.code),
      names: stationNameById,
      liveBoard: boardFeed.live,
      timetable: boardFeed.timetables[`${system}:${st.StationID}`] ?? [],
      platforms: boardFeed.platforms,
      nowMin: taipeiNow.nowMin,
      weekday: taipeiNow.weekday,
      typicalCrowd: crowdTable?.Systems[system],
    }),
  })), [boardEntries, boardFeed, taipeiNow, system, zh, lineNameMap, lineShapes, stationNameById, crowdTable]);

  const boardActiveCode = boardLines.some((l) => l.code === boardLine)
    ? boardLine
    : (boardLines.find((l) => l.stationId === originId)?.code ?? boardLines[0]?.code ?? '');

  const boardStrip: ArrivalsBoardStrip | null = useMemo(() => {
    const entry = boardEntries.find((e) => e.g.code === boardActiveCode);
    const shape = entry ? lineShapes.get(entry.g.code) : undefined;
    if (!entry || !shape) return null;
    const model = buildBoardStrip(shape.patterns, entry.st.StationID, boardFeed.positions);
    return {
      names: model.ids.map((id) => (id ? biName(stationNameById[id], zh) : null)),
      trains: model.trains,
      continuesDown: model.continuesDown,
      continuesUp: model.continuesUp,
    };
  }, [boardEntries, boardActiveCode, boardFeed.positions, zh, lineShapes, stationNameById]);

  // ---- 後續班次 (one direction's upcoming trains, opened from a board card) ----
  const [sheetTarget, setSheetTarget] = useState<{ code: string; dir: BoardDir } | null>(null);
  const sheetLine = sheetTarget ? boardLines.find((l) => l.code === sheetTarget.code) : undefined;
  const sheetDirection = sheetLine?.directions.find((d) => d.dir === sheetTarget?.dir);

  /** Leave the board for 站到站 with the board station as origin, and ask for the destination. */
  const planFromBoard = () => {
    setSheetTarget(null);
    setMetroMode('od');
    setHasSearched(false);
    setModalSystem(system);
    setPickerType('dest');
  };
  /** 站到站 with `stationId` as destination; the rider picks where they start. */
  const planToStation = (stationId: string) => {
    setSheetTarget(null);
    userPickedOriginRef.current = true;
    setNearestMeters(null);
    setDestId(stationId);
    setOriginId('');
    setMetroMode('od');
    setHasSearched(false);
    setModalSystem(system);
    setPickerType('origin');
  };

  // ---- 全線動態 (whole-line view, opened from the board) ----
  const [lineMapCode, setLineMapCode] = useState<string | null>(null);
  const lineMapLines: LineMapLine[] = useMemo(() => {
    if (lineMapCode === null) return [];
    const linesByName = new Map<string, string[]>();
    for (const g of lineGroups) {
      for (const st of g.stations) {
        const key = st.StationName.Zh_tw || st.StationID;
        const codes = linesByName.get(key) ?? [];
        if (!codes.includes(g.code)) codes.push(g.code);
        linesByName.set(key, codes);
      }
    }
    const style = (code: string) => ({
      code,
      label: metroLineLabel(system, code, zh, lineNameMap),
      color: metroLineColor(system, code),
      ink: metroLineInkColor(system, code),
    });
    const toStation = (id: string, code: string) => {
      const n = stationNameById[id];
      const name = biName(n, zh) || id;
      const alt = biName(n, !zh);
      return {
        id,
        name,
        // biName falls back to the other language, so a missing English name would repeat the Chinese one.
        nameAlt: alt === name ? '' : alt,
        transfers: (linesByName.get(n?.Zh_tw || id) ?? []).filter((c) => c !== code).map(style),
      };
    };
    return lineGroups.map((g) => {
      const fallback = g.stations.map((st) => st.StationID);
      const shape = lineShapes.get(g.code) ?? { patterns: [fallback], main: fallback, branches: [] };
      const section = (key: string, title: string, ids: string[]) => ({
        key,
        title,
        stations: ids.map((id) => toStation(id, g.code)),
        trains: lineTrains(boardFeed.positions, ids, shape.patterns),
      });
      return {
        ...style(g.code),
        sections: [
          section('main', '', shape.main),
          ...shape.branches.map((b) => {
            const outer = b.ids[0] === b.junctionId ? b.ids[b.ids.length - 1] : b.ids[0];
            const outerName = biName(stationNameById[outer], zh);
            const junctionName = biName(stationNameById[b.junctionId], zh);
            return section(
              `branch-${outer}`,
              L(`${outerName}支線 · 在${junctionName}分岔`, `${outerName} branch · from ${junctionName}`),
              b.ids,
            );
          }),
        ],
      };
    });
  }, [lineMapCode, lineGroups, lineShapes, stationNameById, boardFeed.positions, system, zh, lineNameMap]);

  const isFavStation = (s?: MetroStation) =>
    Boolean(s && favStations.some((f) => f.system === system && f.nameZh === s.StationName.Zh_tw));

  const toggleFavStation = () => {
    if (!originStation) return;
    if (isFavStation(originStation)) {
      saveFavStations(favStations.filter((f) => !(f.system === system && f.nameZh === originStation.StationName.Zh_tw)));
    } else {
      saveFavStations([...favStations, {
        system,
        stationId: originStation.StationID,
        nameZh: originStation.StationName.Zh_tw || '',
        nameEn: originStation.StationName.En || '',
      }]);
    }
  };

  // 離開捷運分頁時，助理就不再拿到這裡的資料
  useEffect(() => () => { if (assistantSource) assistantSource.current = null; }, [assistantSource]);

  useEffect(() => {
    // The board always occupies the results area, so the hero compacts as it does for results.
    onResultsActiveChange?.(metroMode === 'board' || Boolean(hasSearched && !loading && !error));
  }, [metroMode, error, hasSearched, loading, onResultsActiveChange]);

  const pickFavStation = (key: string) => {
    const f = favStations.find((x) => `${x.system}:${x.stationId}` === key);
    if (!f) return;
    userPickedOriginRef.current = true;
    setNearestMeters(null);
    setBoardLine('');
    if (f.system !== system) { setSystem(f.system); setDestId(''); }
    setOriginId(f.stationId);
  };

  useEffect(() => {
    let active = true;
    getMetroStations(modalSystem).then(res => {
      if (!active) return;
      setModalStations(res);
    });
    return () => { active = false; };
  }, [modalSystem]);

  /** Stations of the system being browsed, split into lines and put in running order. */
  const modalLineGroups = useMemo(
    () => groupMetroStationsByLine(modalSystem, modalStations),
    [modalSystem, modalStations],
  );

  /**
   * Open the picker on the line the user is already on — the station they want
   * is usually a few stops from the one selected, and when picking a
   * destination the origin's line is the best guess. Falls back to the grouped
   * all-lines view, which the 全部 chip always returns to.
   */
  useEffect(() => {
    if (!pickerType || modalLineGroups.length === 0) return;
    if (modalSystem !== system) { setModalLine(''); return; }
    const anchor = (pickerType === 'origin' ? originId : destId)
      || (pickerType === 'dest' ? originId : destId);
    const code = anchor ? metroLineCodeOf(modalSystem, anchor) : '';
    setModalLine(modalLineGroups.some(g => g.code === code) ? code : '');
    // Re-anchors only when the picker opens or the browsed system changes —
    // not on every keystroke or selection change while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickerType, modalSystem, modalLineGroups]);

  useEffect(() => {
    if (userPickedOriginRef.current) return;
    const geo = geoCoords || getCurrentGeo();
    if (!geo) {
      // Location not granted (yet): fall back so the board is not empty just because the
      // browser forgot the permission. A live fix overrides either fallback.
      // 1) the position the rider recorded by tapping a locate button (shared with 台鐵／高鐵),
      // 2) else the metro station last located.
      // (3) the network (IP) location is the effect below.)
      const applyCachedStation = () => {
        const [cachedSys, cachedId] = (getCachedNearest('metro') || '').split(':');
        if (cachedSys && cachedId && METRO_SYSTEMS.some(s => s.code === cachedSys)) {
          if (system !== cachedSys) setSystem(cachedSys);
          originFromIpRef.current = false;
          setOriginId(cachedId);
        }
      };
      const saved = getSavedLocation();
      if (!saved) {
        applyCachedStation();
        return;
      }
      let active = true;
      findNearestMetroAnySystem(saved.lat, saved.lon)
        .then(best => {
          if (!active || userPickedOriginRef.current) return;
          if (!best) { applyCachedStation(); return; }
          if (system !== best.sys) setSystem(best.sys);
          originFromIpRef.current = false;
          setOriginId(best.station.StationID);
        })
        .catch(() => { if (active && !userPickedOriginRef.current) applyCachedStation(); });
      return () => { active = false; };
    }

    let active = true;
    const locate = async () => {
      try {
        const best = await findNearestMetroAnySystem(geo.lat, geo.lon);
        if (!active || !best || userPickedOriginRef.current) return;
        setCachedNearest('metro', `${best.sys}:${best.station.StationID}`);
        if (system !== best.sys) setSystem(best.sys);
        originFromIpRef.current = false;
        setOriginId(best.station.StationID);
        setNearestMeters(best.meters);
      } catch (e) {
        console.error('Auto location failed', e);
      }
    };
    locate();
    return () => { active = false; };
  }, [geoCoords]); // React to geoCoords changes

  // Last resort: the device's network (IP) location, only when nothing above gave a station —
  // no live fix, no recorded tap, no cached station, no origin yet. It is city level, so it
  // shows no distance and is never written to the nearest-station cache. Runs at mount when
  // App already has it, or when it arrives later; the nearest-station lookup loads all seven
  // station lists, so everything is re-checked after it resolves (a pinned route, a pick or a
  // live fix in the meantime wins).
  const originIdRef = useRef(originId);
  originIdRef.current = originId;
  useEffect(() => {
    if (!ipLocation || userPickedOriginRef.current || originIdRef.current) return;
    if (geoCoords || getCurrentGeo() || getSavedLocation()) return;
    const [cachedSys, cachedId] = (getCachedNearest('metro') || '').split(':');
    if (cachedSys && cachedId && METRO_SYSTEMS.some(s => s.code === cachedSys)) return;
    let active = true;
    findNearestMetroAnySystem(ipLocation.lat, ipLocation.lon)
      .then(best => {
        if (!active || !best || userPickedOriginRef.current || originIdRef.current || getCurrentGeo()) return;
        setSystem(best.sys);
        originFromIpRef.current = true;
        setOriginId(best.station.StationID);
      })
      .catch(() => { /* no station near: the board offers 使用目前位置 */ });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ipLocation]);

  useEffect(() => {
    let active = true;
    getMetroStations(system).then(res => {
      if (!active) return;
      setStations(res);
    });
    return () => { active = false; };
  }, [system]);

  const handleSwap = () => {
    userPickedOriginRef.current = true;
    setNearestMeters(null);
    setOriginId(destId);
    setDestId(originId);
    setHasSearched(false);
  };

  const startVoiceSearch = () => {
    // @ts-ignore
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      alert(L('您的瀏覽器不支援語音辨識。', 'Your browser does not support speech recognition.'));
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = zh ? 'zh-TW' : 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setIsListening(true);
    };

    recognition.onresult = (event: any) => {
      const transcript = event.results[0][0].transcript;
      setModalSearch(transcript.replace(/[\.\,\?。，？]/g, '').trim());
      setIsListening(false);
    };

    recognition.onerror = (event: any) => {
      console.error('Speech recognition error', event.error);
      if (event.error === 'not-allowed') {
        alert(L('無法存取麥克風，請確認瀏覽器權限設定。', 'Microphone access denied. Please check your browser permissions.'));
      }
      setIsListening(false);
    };

    recognition.onend = () => {
      setIsListening(false);
    };

    recognition.start();
  };

  const noteUntimedLines = (searchSystem: string, lineIds: string[]) => {
    setUntimedLineIds(lineIds);
    if (lineIds.length === 0) return;
    Promise.all([...new Set(lineIds.map((id) => metroLineOwner(searchSystem, id)))].map(getMetroFrequency))
      .then((rows) => setUntimedFrequency(rows.flat()))
      .catch(() => {});
  };

  const handleSearch = async (sysParam?: string, origParam?: string, destParam?: string) => {
    const activeSystem = sysParam || system;
    const activeOriginId = origParam || originId;
    const activeDestId = destParam || destId;

    if (!activeOriginId || !activeDestId) {
      setError(L('請選擇起點與終點', 'Please select origin and destination.'));
      return;
    }
    if (activeOriginId === activeDestId) {
      setError(L('起點與終點不可相同', 'Origin and destination cannot be the same.'));
      return;
    }
    if (!tryConsumeQuery()) {
      setError(queryThrottleMessage);
      return;
    }
    setError(null);
    setLoading(true);
    setHasSearched(true);
    onSearch?.(); // collapse the search card (parity with rail tabs)

    try {
      const [f, s2s] = await Promise.all([
        getMetroODFare(activeSystem, activeOriginId, activeDestId),
        getMetroS2STravelTime(activeSystem),
      ]);
      setFares(f);
      setVisibleCount(10);
      setExpandedDeparture(null);
      setExpandedRouteDep(null);
      setLivePositions([]);
      setOriginPlatform('');
      setUntimedLineIds([]);
      setUntimedFrequency([]);
      setAlerts([]);
      getMetroAlert(activeSystem).then(setAlerts).catch(() => setAlerts([])); // 營運通阻 (real-time)

      // Interchange tags + boarding platform are built from rarely-changing
      // reference data (LineTransfer + StationTransfer), all static-first and
      // module-cached — no live calls, so this is effectively free per search.
      const [transferEdges, stationTransfers] = await Promise.all([
        getMetroLineTransfer(activeSystem).catch(() => []),
        getMetroStationTransfer(activeSystem).catch(() => []),
      ]);
      const info = new Map<string, InterchangeInfo>();
      const bump = (sid: string, line: string, sec: number, desc: string) => {
        const cur = info.get(sid) ?? { lines: new Set<string>(), sec: Infinity, desc: '' };
        if (line) cur.lines.add(line);
        if (sec > 0) cur.sec = Math.min(cur.sec, sec);
        if (desc && !cur.desc) cur.desc = desc;
        info.set(sid, cur);
      };
      // LineTransfer subs in a 240s fallback when TDX omits the real time; treat
      // that sentinel as "unknown" so the badge never shows a fabricated walk time.
      for (const e of transferEdges) bump(e.fromId, e.toLineId, e.transferTimeSec === METRO_TRANSFER_FALLBACK_SEC ? 0 : e.transferTimeSec, '');
      for (const st of stationTransfers) bump(st.fromStationId, st.toLineId, st.transferTimeSec, st.description);
      setInterchangeInfo(info);
      setStationTransferDetails(stationTransfers);
      setLineTransferEdges(transferEdges);
      setTransferPopup(null);

      const j = computeSameLineJourney(s2s, activeOriginId, activeDestId, zh);
      {
        // Matched by name: an interchange is one StationID per line, and any of them will do.
        const timedNames = new Set(s2s.flatMap((l) => l.segments.flatMap((sg) => [sg.fromName?.Zh_tw, sg.toName?.Zh_tw])));
        const searched = await getMetroStations(activeSystem);
        setStationsWithoutTimes(
          [activeOriginId, activeDestId]
            .map((id) => searched.find((st) => st.StationID === id))
            .filter((st): st is MetroStation => Boolean(st) && !timedNames.has(st!.StationName.Zh_tw))
            .map((st) => getStationName(st)),
        );
      }
      setJourney(j);

      const systemStations = activeSystem === system ? stations : await getMetroStations(activeSystem);
      if (activeSystem !== system) {
        setStations(systemStations);
      }

      let routeFound = j !== null;
      if (j) {
        // Same line: load static timetable for the origin station and shape into departures.
        setRoute(null);
        setRouteDepartures([]);
        // Best-effort boarding platform for the origin in this travel direction (static).
        getMetroStationPlatform(activeSystem).then((plats) => {
          // A platform row names a station it departs toward — the terminus (TDX) or just the
          // next stop (the hand-made 台北捷運 table) — so accept any station on the travel side of
          // the origin. No match shows no platform: guessing would be wrong half the time.
          const travelSign = Math.sign(j.destIndex - j.originIndex);
          const towardTravel = (id: string) => {
            const k = j.lineStopIds.indexOf(id);
            return k >= 0 && Math.sign(k - j.originIndex) === travelSign;
          };
          const pick = plats.find((p) =>
            p.stationId === activeOriginId &&
            (!p.lineId || !j.lineId || p.lineId === j.lineId) &&
            (towardTravel(p.destStationId) ||
              ((zh ? p.destName?.Zh_tw : p.destName?.En) || '') === j.directionTerminusName));
          setOriginPlatform(pick?.platform || '');
        }).catch(() => {});
        try {
          const res = await fetch(`/data/metro_${activeSystem}/${activeOriginId}.json`);
          if (res.ok) {
            const data = await res.json();
            const now = new Date();
            const nowHHMM = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
            let deps = buildMetroDepartures(data, j, zh, nowHHMM);
            if (j.ringEnd) {
              const endTimetable = await fetch(`/data/metro_${activeSystem}/${j.ringEnd.stopId}.json`)
                .then((r) => (r.ok ? r.json() : []))
                .catch(() => []);
              deps = keepRingContinuations(deps, j, endTimetable);
            }
            
            setDepartures(deps);
          } else {
            setDepartures([]);
            noteUntimedLines(activeSystem, [j.lineId]);
          }
        } catch {
          setDepartures([]);
          noteUntimedLines(activeSystem, [j.lineId]);
        }
      } else {
        // Cross-line: compute an in-system transfer route (reuse the edges fetched above).
        setDepartures([]);
        setRouteDepartures([]);
        setRouteVisibleCount(8);
        setExpandedRouteDep(null);
        try {
          const originName = (zh ? systemStations.find(s => s.StationID === activeOriginId)?.StationName.Zh_tw : systemStations.find(s => s.StationID === activeOriginId)?.StationName.En) || activeOriginId;
          const destName = (zh ? systemStations.find(s => s.StationID === activeDestId)?.StationName.Zh_tw : systemStations.find(s => s.StationID === activeDestId)?.StationName.En) || activeDestId;
          let routeLines = s2s;
          let r = computeMetroRoute(routeLines, transferEdges, originName, destName, zh);
          const ownStops = new Set(s2s.flatMap((l) => l.segments.flatMap((sg) => [sg.fromId, sg.toId])));
          const partner = metroPartnerSystem(activeSystem);
          if (!r && partner) {
            const [partnerS2S, partnerEdges] = await Promise.all([
              getMetroS2STravelTime(partner),
              getMetroLineTransfer(partner).catch(() => []),
            ]);
            routeLines = [...s2s, ...partnerS2S];
            r = computeMetroRoute(routeLines, [...transferEdges, ...partnerEdges], originName, destName, zh);
          }
          setRoute(r);
          routeFound = r !== null;

          // Scheduled departures for the whole transfer trip: each leg is a
          // same-line journey, so chain the boarding stations' static
          // timetables (first line now-or-later → walk → next train …).
          if (r) {
            const legJourneys = r.legs.map((leg) =>
              computeSameLineJourney(routeLines, leg.stopIds[0], leg.stopIds[leg.stopIds.length - 1], zh));
            if (legJourneys.every((lj): lj is SameLineJourney => lj !== null)) {
              const legTimetables = await Promise.all(r.legs.map(async (leg) => {
                try {
                  const legSystem = ownStops.has(leg.stopIds[0]) ? activeSystem : partner;
                  const res = await fetch(`/data/metro_${legSystem}/${leg.stopIds[0]}.json`);
                  return res.ok ? await res.json() : [];
                } catch { return []; }
              }));
              noteUntimedLines(activeSystem, [...new Set(r.legs.filter((_, k) => !legTimetables[k]?.length).map((l) => l.lineId))]);
              const now = new Date();
              const nowHHMM = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
              setRouteDepartures(buildMetroRouteDepartures(
                legTimetables,
                legJourneys,
                r.transfers.map((t) => t.transferTimeSec),
                zh,
                nowHHMM,
              ));
            }
          }
        } catch (e) {
          console.error(e);
          setRoute(null);
        }
      }

      // Fire-and-forget analytics, mirroring other timetable searches.
      logQuery({
        transportType: 'metro',
        originStationId: activeOriginId,
        originStationName: (zh ? systemStations.find(s => s.StationID === activeOriginId)?.StationName.Zh_tw : systemStations.find(s => s.StationID === activeOriginId)?.StationName.En) || activeOriginId,
        destStationId: activeDestId,
        destStationName: (zh ? systemStations.find(s => s.StationID === activeDestId)?.StationName.Zh_tw : systemStations.find(s => s.StationID === activeDestId)?.StationName.En) || activeDestId,
        queryDate: taiwanDateString(),
        tripType: 'one-way',
        activeFilter: activeSystem,
        resultCount: routeFound ? 1 : 0,
      });
    } catch (e) {
      console.error(e);
      setError(L('無法取得捷運資料', 'Failed to fetch metro data.'));
    } finally {
      setLoading(false);
    }
  };

  const useCurrentLocation = async () => {
    try {
      const geo = await requestGeolocation(8000, 0);
      saveLocation(geo); // 按定位 = 記下這個位置（再按一次就覆寫）
      const best = await findNearestMetroAnySystem(geo.lat, geo.lon);
      if (best) {
        userPickedOriginRef.current = true;
        if (system !== best.sys) {
          setSystem(best.sys);
          if (pickerType === 'origin') setDestId('');
          else setOriginId('');
        }
        if (pickerType === 'origin') {
          setCachedNearest('metro', `${best.sys}:${best.station.StationID}`);
          setOriginId(best.station.StationID);
          setNearestMeters(best.meters);
          setBoardLine('');
        } else setDestId(best.station.StationID);
        setPickerType(null);
        setHasSearched(false);
      } else {
        setError(L('附近無捷運站', 'No metro stations nearby.'));
      }
    } catch {
      setError(L('無法取得目前位置，請改選手動選擇車站。', 'Could not get location. Please select manually.'));
    }
  };

  /**
   * The locate icon on the board header and beside 查詢捷運資訊: asks for location (only on
   * this tap — never on load) and makes the nearest station the board station / 站到站 origin.
   */
  const [locating, setLocating] = useState(false);
  const locateHere = async () => {
    setLocating(true);
    setError(null);
    try {
      const geo = await requestGeolocation(8000, 0);
      saveLocation(geo); // 按定位 = 記下這個位置（再按一次就覆寫），台鐵／高鐵共用
      const best = await findNearestMetroAnySystem(geo.lat, geo.lon);
      if (!best) {
        setError(L('附近無捷運站', 'No metro stations nearby.'));
        return;
      }
      userPickedOriginRef.current = true;
      setCachedNearest('metro', `${best.sys}:${best.station.StationID}`);
      if (system !== best.sys) {
        setSystem(best.sys);
        setDestId('');
      } else if (best.station.StationID === destId) {
        setDestId(originId);
      }
      setOriginId(best.station.StationID);
      setNearestMeters(best.meters);
      setBoardLine('');
      setHasSearched(false);
    } catch (err) {
      const denied = (err as GeolocationPositionError | undefined)?.code === 1;
      setError(denied
        ? L('定位權限被拒，請在瀏覽器設定中允許', 'Location blocked — allow it in browser settings')
        : L('無法取得目前位置', 'Could not get your location'));
    } finally {
      setLocating(false);
    }
  };

  const getStationName = (s?: MetroStation) => {
    if (!s) return '';
    return (zh ? s.StationName.Zh_tw : s.StationName.En) || s.StationName.Zh_tw || '';
  };

  // Fare breakdown: headline the full/adult fare (not the cheapest concession),
  // list the remaining passenger categories (學生/敬老/兒童/愛心/電子票證…) as chips.
  const fareList = fares ?? [];
  const primaryFare = fareList.find(f => f.category === 'full') ?? fareList[0] ?? null;
  const otherFares = fareList.filter(f => f !== primaryFare);
  const fareLabel = (f: MetroFare) => (zh ? f.label : f.labelEn) || f.label;
  const sameLineRideStopCount = journey ? Math.max(0, journey.stopNames.length - 1) : 0;
  const untimedLineNames = untimedLineIds.map((id) => lineLabel(id)).join(zh ? '、' : ', ');
  const untimedHeadwayText = untimedLineIds.map((id) => {
    const h = metroHeadwayAt(untimedFrequency, id, taipeiNow.weekday, taipeiNow.nowMin);
    if (!h) return '';
    const span = h.minMins === h.maxMins ? `${h.minMins}` : `${h.minMins}–${h.maxMins}`;
    return L(`${lineLabel(id)}現在約 ${span} 分一班。`, ` ${lineLabel(id)} runs about every ${span} min now.`);
  }).join('');
  const noTimesNotice = untimedLineIds.length > 0
    ? L(`目前沒有${untimedLineNames}的時刻表資料，先顯示路線與約略車程，實際請依現場班次。${untimedHeadwayText}`,
        `No timetable data for ${untimedLineNames}; showing the route and approximate ride times. Take the next train on site.${untimedHeadwayText}`)
    : L('目前沒有可顯示的班次時刻，先顯示乘車站點順序。', 'No displayable departures right now; showing the ride stop sequence.');
  const routeRideStopCount = route?.legs.reduce((sum, leg) => sum + Math.max(0, leg.stopNames.length - 1), 0) ?? 0;

  /**
   * AI 乘車助理看的資料：只有畫面上正在顯示的那一份（看板或站到站結果），
   * 時間、分鐘、票價照畫面上的數字，不另外算或補。發問時才呼叫，所以分鐘數是當下的。
   */
  const buildAssistantData = (): MetroAssistantData | null => {
    const sys = METRO_SYSTEMS.find((x) => x.code === system);
    if (!sys) return null;
    const data: MetroAssistantData = { system: zh ? sys.zh : sys.en, mode: metroMode, alerts: [] };
    const alertTitles = (list: MetroAlert[]) => list.map((a) => a.title).filter(Boolean).slice(0, 3);
    if (metroMode === 'board') {
      data.alerts = alertTitles(boardFeed.alerts);
      const station = getStationName(originStation);
      if (!station || boardLines.length === 0) return data;
      data.board = {
        station,
        lines: boardLines.map((l) => ({
          line: l.label,
          directions: l.directions.map((d): MetroAssistantDirection => {
            const names = d.terminusNames.map((n) => biName(n, zh)).filter(Boolean);
            const trains = (d.upcoming.length ? d.upcoming : [d.next, d.following].filter((t): t is NonNullable<typeof t> => t !== null))
              .slice(0, 4)
              .map((t) => ({ minutes: t.minutes, live: t.live, ...(!!t.time && !t.live && { time: t.time }) }));
            return {
              heading: zh ? `往 ${names.join('／')}` : `to ${names.join(' / ')}`,
              ...(!!d.platform && { platform: d.platform }),
              ...(d.isLineEnd && { lineEnd: true }),
              ...(d.noService && { noService: true }),
              trains,
              ...(!!d.firstTrain && { first: d.firstTrain }),
              ...(!!d.lastTrain && { last: d.lastTrain }),
              ...(d.typicalCrowd && { crowd: { level: d.typicalCrowd.level, hour: d.typicalCrowd.hour } }),
            };
          }),
        })),
      };
      return data;
    }
    data.alerts = alertTitles(alerts);
    if (!hasSearched || loading || error || !originStation || !destStation) return data;
    const minutesOf = (sec: number) => Math.ceil(sec / 60);
    const trip: NonNullable<MetroAssistantData['trip']> = {
      origin: getStationName(originStation),
      destination: getStationName(destStation),
      fares: fareList.map((f) => ({ label: fareLabel(f), price: f.price })),
      legs: [],
      transfers: [],
      departures: [],
      headways: [],
      ...(untimedLineIds.length > 0 && { untimed: true }),
      ...(!!originPlatform && { platform: originPlatform }),
    };
    for (const id of untimedLineIds) {
      const h = metroHeadwayAt(untimedFrequency, id, taipeiNow.weekday, taipeiNow.nowMin);
      if (h) trip.headways.push({ line: lineLabel(id), minMin: h.minMins, maxMin: h.maxMins });
    }
    if (journey) {
      trip.travelMin = minutesOf(journey.travelTimeSec);
      trip.legs.push({
        line: lineLabel(lineStyleOf(journey.stopIds).code),
        from: journey.stopNames[0] ?? trip.origin,
        to: journey.stopNames[journey.stopNames.length - 1] ?? trip.destination,
        stops: sameLineRideStopCount,
        rideMin: minutesOf(journey.travelTimeSec),
      });
      trip.departures = departures.map((d) => ({ dep: d.departureTime, arr: d.arrivalTime, heading: d.destName }));
    } else if (route) {
      trip.travelMin = minutesOf(route.totalTimeSec);
      trip.legs = route.legs.map((leg) => ({
        line: lineLabel(lineStyleOf(leg.stopIds).code),
        from: leg.fromName,
        to: leg.toName,
        stops: Math.max(0, leg.stopNames.length - 1),
        rideMin: minutesOf(leg.rideTimeSec),
      }));
      trip.transfers = route.transfers.map((x) => ({
        station: x.stationName,
        ...(x.sameLine ? { sameLine: true } : { walkMin: minutesOf(x.transferTimeSec) }),
      }));
      trip.departures = routeDepartures.map((rd) => ({
        dep: rd.departureTime,
        ...(!!rd.arrivalTime && { arr: rd.arrivalTime }),
        heading: rd.legs[0]?.destName,
        legs: rd.legs.map((l) => ({
          ...(!!l.departureTime && { dep: l.departureTime }),
          ...(!!l.arrivalTime && { arr: l.arrivalTime }),
          heading: l.destName,
          waitMin: Math.round(l.waitSec / 60),
        })),
      }));
    } else {
      trip.noRoute = true;
    }
    data.trip = trip;
    return data;
  };
  if (assistantSource) assistantSource.current = buildAssistantData;

  /**
   * Per-leg stop diagram for a transfer route. With a scheduled run (`rd`)
   * every stop shows its actual clock time; without one it falls back to the
   * cumulative "+N 分" offsets — the same visual as the single-line diagram.
   * A leg of `rd` with no clock time (no timetable) shows offsets from its own boarding stop.
   */
  const renderRouteLegDiagram = (r: MetroRoute, rd?: MetroRouteDeparture) => (
    <div className="flex flex-col gap-4">
      {r.legs.map((leg, i) => {
        // Offset of this leg's boarding stop from the journey start
        // (previous rides + previous transfer walks).
        const legStartSec = r.legs
          .slice(0, i)
          .reduce((acc, l, k) => acc + l.rideTimeSec + (r.transfers[k]?.transferTimeSec ?? 0), 0);
        const ls = lineStyleOf(leg.stopIds);
        return (
          <React.Fragment key={i}>
            <div className="rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-200/70 dark:border-white/10 p-3 sm:p-4">
              <div className="flex items-start gap-3 mb-3">
                <span
                  className="mt-0.5 self-start px-2.5 py-1 rounded-full text-xs font-black tracking-wide whitespace-nowrap"
                  style={{ backgroundColor: ls.color, color: ls.ink }}
                >
                  {lineLabel(leg.lineId)}
                </span>
                <div className="flex flex-col gap-0.5 min-w-0">
                  <span className="font-bold text-slate-900 dark:text-white">{leg.fromName} → {leg.toName}</span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {rd ? (
                      <>
                        <span className="font-bold tabular-nums text-slate-700 dark:text-slate-200">
                          {rd.legs[i]?.departureTime
                            ? `${rd.legs[i].departureTime}→${rd.legs[i].arrivalTime}`
                            : L(`依現場班次 · 車程約 ${Math.ceil(leg.rideTimeSec / 60)} 分`, `Next train on site · ~${Math.ceil(leg.rideTimeSec / 60)} min ride`)}
                        </span>
                        {' · '}
                        {L(`往${rd.legs[i]?.destName}`, `to ${rd.legs[i]?.destName}`)}
                        {' · '}
                        {L(`經 ${Math.max(0, leg.stopNames.length - 1)} 站`, `${Math.max(0, leg.stopNames.length - 1)} stops`)}
                      </>
                    ) : (
                      <>
                        {L(`經 ${Math.max(0, leg.stopNames.length - 1)} 站`, `${Math.max(0, leg.stopNames.length - 1)} stops`)}
                        {' · '}
                        {Math.ceil(leg.rideTimeSec / 60)} {L('分鐘', 'min')}
                      </>
                    )}
                  </span>
                </div>
              </div>

              <div className="relative pl-1">
                {leg.stopNames.map((name, stopIndex) => {
                  const isFirst = stopIndex === 0;
                  const isLast = stopIndex === leg.stopNames.length - 1;
                  const isJourneyOrigin = i === 0 && isFirst;
                  const isJourneyDest = i === r.legs.length - 1 && isLast;
                  const isTransferStop = isLast && i < r.legs.length - 1;
                  const sid = leg.stopIds?.[stopIndex];
                  const ic = (!isFirst && !isLast && sid) ? interchangeInfo.get(sid) : undefined;
                  // Beside clock times the wait is unknown, so count from boarding this leg instead.
                  const offsetSec = (rd ? 0 : legStartSec) + (leg.stopOffsetsSec?.[stopIndex] ?? 0);
                  const legDeparture = rd?.legs[i]?.departureTime;
                  const stationTime = legDeparture
                    ? addMinutesToHHMM(legDeparture, leg.stopOffsetsSec?.[stopIndex] ?? 0)
                    : '';
                  return (
                    <div key={`${leg.lineId}-${name}-${stopIndex}`} className="flex items-stretch gap-3">
                      <div className="flex flex-col items-center w-5 shrink-0 relative">
                        {!isFirst && <div className="w-[3px] h-1/2 absolute top-0 opacity-60" style={{ backgroundColor: ls.color }} />}
                        {!isLast && <div className="w-[3px] h-1/2 absolute bottom-0 opacity-60" style={{ backgroundColor: ls.color }} />}
                        <div
                          className={`relative z-10 mt-[14px] w-3 h-3 rounded-full border-2 ${
                            isFirst || isLast ? 'bg-amber-400 border-white dark:border-slate-900' : 'bg-white dark:bg-slate-900'
                          }`}
                          style={isFirst || isLast ? undefined : { borderColor: ls.color }}
                        />
                      </div>
                      <div className="flex flex-1 items-center justify-between gap-2 py-2.5 border-b border-slate-100 dark:border-white/5 min-w-0">
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                          <span className={`text-sm sm:text-base font-black tracking-tight truncate ${
                            (isJourneyOrigin || isJourneyDest) ? 'text-amber-600 dark:text-amber-400'
                              : isFirst || isLast ? 'text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-300'
                          }`}>{name}</span>
                          {(isJourneyOrigin || isJourneyDest) && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-400/15 text-amber-600 dark:text-amber-400 text-[9px] font-black uppercase tracking-widest">
                              {isJourneyOrigin ? L('起點', 'Origin') : L('終點', 'Dest')}
                            </span>
                          )}
                          {isFirst && !isJourneyOrigin && (
                            <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[9px] font-black uppercase tracking-widest">
                              {L('上車', 'Board')}
                            </span>
                          )}
                          {isTransferStop && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-400/15 text-amber-600 dark:text-amber-400 text-[9px] font-black uppercase tracking-widest">
                              {L('轉乘', 'Transfer')}
                            </span>
                          )}
                            {ic && (ic.lines.size > 0 || (Number.isFinite(ic.sec) && ic.sec > 0)) && (
                            <button
                              type="button"
                              title={ic.desc || undefined}
                              onClick={(e) => { e.stopPropagation(); if (sid) setTransferPopup({ stationId: sid, stationName: name }); }}
                              className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700/70 text-slate-600 dark:text-slate-300 text-[9px] font-black uppercase tracking-widest cursor-pointer hover:bg-slate-300/80 dark:hover:bg-slate-600/80 hover:text-slate-800 dark:hover:text-white transition-colors"
                            >
                              <ArrowRightLeft className="w-2.5 h-2.5" />
                              {L('轉乘', 'Transfer')}
                              {ic.lines.size > 0 ? ` ${[...ic.lines].map(c => lineLabel(c)).join('/')}` : ''}
                              {Number.isFinite(ic.sec) && ic.sec > 0 ? ` · ${Math.ceil(ic.sec / 60)}${L('分', 'm')}` : ''}
                            </button>
                            )}
                          </div>
                          {rd && renderMetroFootfall(name, stationTime, rd.legs[i]?.departureTime ?? '')}
                        </div>
                        <span className="font-mono font-bold tabular-nums text-xs sm:text-sm text-slate-500 dark:text-slate-400 shrink-0">
                          {stationTime || <>+{Math.ceil(offsetSec / 60)} {L('分', 'm')}</>}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            {i < r.legs.length - 1 && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-500/10 text-xs font-semibold text-amber-700 dark:text-amber-300 flex-wrap">
                <ArrowRightLeft className="w-4 h-4 shrink-0" />
                {r.transfers[i]?.sameLine
                  ? L(`在 ${r.transfers[i]?.stationName ?? ''} 換車 · 同一條線的支線，站內換乘`,
                      `Change trains at ${r.transfers[i]?.stationName ?? ''} · branch of the same line, no exit needed`)
                  : L(`在 ${r.transfers[i]?.stationName ?? ''} 轉乘 · 步行約 ${Math.ceil((r.transfers[i]?.transferTimeSec ?? 0) / 60)} 分`,
                      `Transfer at ${r.transfers[i]?.stationName ?? ''} · ~${Math.ceil((r.transfers[i]?.transferTimeSec ?? 0) / 60)} min walk`)}
                {rd && (rd.legs[i + 1]?.waitSec ?? 0) > 0 && (
                  <span className="opacity-80">{L(`· 候車 ${Math.ceil((rd.legs[i + 1]?.waitSec ?? 0) / 60)} 分`, `· ${Math.ceil((rd.legs[i + 1]?.waitSec ?? 0) / 60)} min wait`)}</span>
                )}
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );

  const isPinned = pinnedRoutes.some(r => r.system === system && r.originId === originId && r.destId === destId);

  const togglePinRoute = () => {
    if (!originStation || !destStation) return;
    const key = `${system}-${originId}-${destId}`;
    if (isPinned) {
      savePinnedRoutes(pinnedRoutes.filter(r => r.id !== key));
    } else {
      const newPin: PinnedRoute = {
        id: key,
        system,
        originId,
        originNameZh: originStation.StationName.Zh_tw,
        originNameEn: originStation.StationName.En,
        destId,
        destNameZh: destStation.StationName.Zh_tw,
        destNameEn: destStation.StationName.En,
      };
      savePinnedRoutes([...pinnedRoutes, newPin]);
    }
  };

  // 到站看板 | 站到站 — underline tabs at the top of whichever card leads the mode (the station
  // card on the board, the form card in 站到站), so the switch costs no row of its own on a phone.
  const modeTabs = (
    <div role="tablist" aria-label={L('捷運查詢方式', 'Metro view')} className="flex gap-5 -mt-1 mb-3 border-b border-slate-100 dark:border-slate-800">
      {([['board', L('到站看板', 'Arrivals')], ['od', L('站到站', 'Station to station')]] as const).map(([mode, label]) => {
        const active = metroMode === mode;
        return (
          <button
            key={mode}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => setMetroMode(mode)}
            className={`relative pb-2 text-sm font-black transition-colors ${
              active ? 'text-cyan-700 dark:text-cyan-400' : 'text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300'
            }`}
          >
            {label}
            {active && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-cyan-600 dark:bg-cyan-400" />}
          </button>
        );
      })}
    </div>
  );

  return (
    // While results show, the hero drops the gap under its transport tabs (in board mode nothing of
    // ours sits there — the board is portaled below), so the 站到站 card brings its own.
    <div className={`animate-in fade-in slide-in-from-bottom-4 duration-500 flex flex-col items-center w-full ${
      metroMode === 'od' && hasSearched && !loading && !error ? 'pt-3' : ''
    }`}>

      {/* The board sits below the search card on the page background (where station-to-station
          results go), as designed in the A/B mock-ups — not nested inside the white search card. */}
      {metroMode === 'board' && (() => {
        const boardView = (
          <>
            <MetroArrivalsBoard
              zh={zh}
              stationName={getStationName(originStation)}
              stationNameAlt={originStation ? (zh ? originStation.StationName.En : originStation.StationName.Zh_tw) || '' : ''}
              systemName={(() => { const m = METRO_SYSTEMS.find((x) => x.code === system); return m ? (zh ? m.zh : m.en) : ''; })()}
              lines={boardLines}
              activeCode={boardActiveCode}
              onSelectLine={setBoardLine}
              strip={boardStrip}
              nearestMeters={nearestMeters}
              isFavourite={isFavStation(originStation)}
              onToggleFavourite={toggleFavStation}
              favourites={favStations.map((f) => ({
                key: `${f.system}:${f.stationId}`,
                name: (zh ? f.nameZh : f.nameEn) || f.nameZh,
                active: f.system === system && f.nameZh === originStation?.StationName.Zh_tw,
              }))}
              onPickFavourite={pickFavStation}
              onFindStation={() => { setModalSystem(system); setPickerType('origin'); }}
              onLocate={isGeoSupported() ? locateHere : undefined}
              locating={locating}
              alerts={boardFeed.alerts}
              loading={boardFeed.loading}
              updatedAt={boardFeed.updatedAt}
              crowdMonth={crowdTable?.Month ?? null}
              modeTabs={modeTabs}
              onOpenLineMap={() => setLineMapCode(boardActiveCode || lineGroups[0]?.code || '')}
              onOpenDirection={(code, dir) => setSheetTarget({ code, dir })}
              onPlanFrom={planFromBoard}
            />
            {error && (
              <div className="w-full max-w-3xl mt-3 text-sm font-medium text-rose-600 bg-rose-50 dark:bg-rose-500/10 dark:text-rose-400 px-4 py-2 rounded-xl">{error}</div>
            )}
          </>
        );
        return resultsMount
          ? createPortal(
              <section className="max-w-3xl mx-auto px-4 pb-6 sm:pb-32 relative z-20 flex flex-col items-center animate-in fade-in slide-in-from-bottom-4 duration-500">
                {boardView}
              </section>,
              resultsMount,
            )
          : boardView;
      })()}

      {metroMode === 'board' && sheetLine && sheetDirection && (
        <MetroDepartureSheet
          zh={zh}
          stationName={getStationName(originStation)}
          line={sheetLine}
          direction={sheetDirection}
          onClose={() => setSheetTarget(null)}
          onPlanFrom={planFromBoard}
          onPlanTo={() => planToStation(sheetLine.stationId)}
        />
      )}

      {lineMapCode !== null && lineMapLines.length > 0 && (
        <MetroLineMap
          zh={zh}
          lines={lineMapLines}
          activeCode={lineMapCode}
          onSelectLine={setLineMapCode}
          currentStationIds={boardEntries.map((e) => e.st.StationID)}
          backLabel={getStationName(originStation) || L('到站看板', 'Arrivals')}
          onPickStation={(id) => {
            userPickedOriginRef.current = true;
            setNearestMeters(null);
            setOriginId(id);
            setBoardLine(metroLineCodeOf(system, id));
            if (id === destId) setDestId('');
            setLineMapCode(null);
          }}
          onClose={() => setLineMapCode(null)}
        />
      )}

      {/* 站到站 — one card in the arrivals board's header style: stations, search, saved routes */}
      {metroMode === 'od' && (
        <div className="relative z-50 w-full max-w-3xl rounded-[1.75rem] border border-slate-200/70 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_12px_32px_-20px_rgba(8,145,178,0.45)] p-4 sm:p-5">
          {modeTabs}
          <div className="flex items-center gap-2 sm:gap-4">
            <button
              type="button"
              onClick={() => { setModalSystem(system); setPickerType('origin'); }}
              className="flex-1 min-w-0 flex flex-col items-start text-left rounded-2xl px-2 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
            >
              <span className="text-[10px] font-black uppercase tracking-widest text-cyan-700 dark:text-cyan-400">{L('出發', 'From')}</span>
              <span className={`mt-0.5 max-w-full text-2xl sm:text-3xl font-black tracking-tight truncate ${originStation ? 'text-slate-900 dark:text-white' : 'text-slate-300 dark:text-slate-600'}`}>
                {getStationName(originStation) || L('選擇起點', 'Origin')}
              </span>
              {renderStationLineDots(originStation, 'start')}
            </button>

            <button
              type="button"
              onClick={handleSwap}
              aria-label={L('對調起訖站', 'Swap stations')}
              className="group w-11 h-11 shrink-0 rounded-full bg-slate-100 dark:bg-slate-800 grid place-items-center hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
            >
              <ArrowRightLeft className="w-5 h-5 text-cyan-700 dark:text-cyan-400 group-hover:rotate-180 transition-transform duration-500" />
            </button>

            <button
              type="button"
              onClick={() => { setModalSystem(system); setPickerType('dest'); }}
              className="flex-1 min-w-0 flex flex-col items-end text-right rounded-2xl px-2 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
            >
              <span className="text-[10px] font-black uppercase tracking-widest text-cyan-700 dark:text-cyan-400">{L('抵達', 'To')}</span>
              <span className={`mt-0.5 max-w-full text-2xl sm:text-3xl font-black tracking-tight truncate ${destStation ? 'text-slate-900 dark:text-white' : 'text-slate-300 dark:text-slate-600'}`}>
                {getStationName(destStation) || L('選擇終點', 'Dest')}
              </span>
              {renderStationLineDots(destStation, 'end')}
            </button>
          </div>

          {error && (
            <div className="mt-3 text-sm font-medium text-rose-600 bg-rose-50 dark:bg-rose-500/10 dark:text-rose-400 px-4 py-2 rounded-xl">
              {error}
            </div>
          )}

          <div className="mt-4 flex items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={() => handleSearch()}
            disabled={loading || queryThrottled || !originId || !destId}
            className="flex-1 min-w-0 flex items-center justify-center gap-2 py-3.5 rounded-2xl bg-gradient-to-r from-cyan-600 to-teal-600 text-white text-base font-bold ring-1 ring-inset ring-white/15 shadow-[0_10px_34px_-8px_rgba(8,145,178,0.5)] hover:from-cyan-500 hover:to-teal-500 active:scale-[0.99] transition-all disabled:opacity-50 disabled:active:scale-100 disabled:cursor-not-allowed"
          >
            {loading ? (
              <div className="w-5 h-5 border-3 border-white/30 border-t-white rounded-full animate-spin" />
            ) : (
              <Search className="w-5 h-5 stroke-[2.5]" />
            )}
            <span>{loading ? L('查詢中...', 'Searching...') : L('查詢捷運資訊', 'Search Metro')}</span>
          </button>
          {isGeoSupported() && (
            <button
              type="button"
              onClick={locateHere}
              disabled={locating}
              aria-label={L('以目前位置設為起點', 'Use current location as origin')}
              title={L('以目前位置設為起點', 'Use current location as origin')}
              className="shrink-0 w-[3.25rem] h-[3.25rem] rounded-2xl flex items-center justify-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-cyan-700 dark:text-cyan-400 shadow-sm hover:bg-cyan-50 hover:border-cyan-200 dark:hover:bg-slate-700 active:scale-95 transition-all disabled:cursor-wait"
            >
              <LocateFixed className={`w-5 h-5 stroke-[2.25] ${locating ? 'animate-pulse' : ''}`} />
            </button>
          )}
          </div>

          {/* Saved routes — the board's 收藏 row, for station pairs */}
          {pinnedRoutes.length > 0 && (
            <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
              <span className="shrink-0 text-[10px] font-black uppercase tracking-widest text-slate-400 mr-1">{L('常用路線', 'Saved')}</span>
              {pinnedRoutes.map((r) => {
                const sysMeta = METRO_SYSTEMS.find(x => x.code === r.system);
                const sysTag = sysMeta ? (zh ? sysMeta.zh : sysMeta.en).replace('捷運', '').replace('Metro', '').trim() : '';
                return (
                  <span key={r.id} className="shrink-0 flex items-center rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    <button
                      type="button"
                      onClick={() => {
                        userPickedOriginRef.current = true; // 定位晚回來不能換掉乘客選的路線
                        setSystem(r.system);
                        setNearestMeters(null);
                        setOriginId(r.originId);
                        setDestId(r.destId);
                        handleSearch(r.system, r.originId, r.destId);
                      }}
                      className="flex items-center gap-1.5 pl-3 pr-1 py-1.5 text-[13px] font-bold hover:text-cyan-700 dark:hover:text-cyan-400"
                    >
                      {sysTag && <span className="text-[10px] font-black text-slate-400">{sysTag}</span>}
                      <span>{zh ? r.originNameZh : r.originNameEn}</span>
                      <ArrowRight className="w-3 h-3 text-slate-400" />
                      <span>{zh ? r.destNameZh : r.destNameEn}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => savePinnedRoutes(pinnedRoutes.filter(x => x.id !== r.id))}
                      aria-label={L('移除常用路線', 'Remove saved route')}
                      className="p-1.5 mr-0.5 rounded-full text-slate-400 hover:text-rose-500 hover:bg-slate-200 dark:hover:bg-slate-700"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Results — portaled to the App-level mount so they sit where rail results do */}
      {resultsMount && metroMode === 'od' && hasSearched && !loading && !error && createPortal(
        <section className="max-w-3xl mx-auto px-4 pb-6 sm:pb-32 relative z-20 scroll-mt-24 animate-in fade-in slide-in-from-bottom-4 duration-500">

          {/* Service alerts (營運通阻) */}
          {alerts.length > 0 && (
            <div className="mb-3 rounded-2xl border border-amber-200 dark:border-amber-800/40 bg-amber-50 dark:bg-amber-900/15 p-3.5">
              <div className="flex items-center gap-2 mb-1.5 text-amber-700 dark:text-amber-400 font-black text-sm">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {L('營運通阻', 'Service Alerts')}
                <span className="text-[11px] font-bold opacity-70">({alerts.length})</span>
              </div>
              <ul className="flex flex-col gap-1.5">
                {alerts.slice(0, 5).map((a, i) => (
                  <li key={i} className="text-sm text-amber-800/90 dark:text-amber-300/90 leading-snug">
                    <span className="font-semibold">{a.title || a.description}</span>
                    {a.description && a.title && a.description !== a.title && (
                      <span className="opacity-80"> — {a.description}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Summary — the arrivals board's station-header card: trip, lines ridden, fares */}
          <div className="mb-5 rounded-[1.75rem] border border-slate-200/70 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_12px_32px_-20px_rgba(8,145,178,0.45)] p-4 sm:p-5 flex flex-col gap-3">
            <div className="flex items-start gap-3">
              <h2 className="flex-1 min-w-0 flex items-center gap-2 text-2xl sm:text-3xl font-black tracking-tight text-slate-900 dark:text-white">
                <span className="truncate">{getStationName(originStation) || '—'}</span>
                <ArrowRight className="w-6 h-6 shrink-0 text-slate-300 dark:text-slate-600" />
                <span className="truncate">{getStationName(destStation) || '—'}</span>
              </h2>
              <button
                type="button"
                onClick={togglePinRoute}
                aria-pressed={isPinned}
                aria-label={isPinned ? L('從常用路線移除', 'Unpin commute route') : L('加入常用路線', 'Pin commute route')}
                title={isPinned ? L('從常用路線移除', 'Unpin commute route') : L('加入常用路線', 'Pin commute route')}
                className="w-10 h-10 shrink-0 rounded-full bg-slate-100 dark:bg-slate-800 grid place-items-center hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
              >
                <Pin className={`w-5 h-5 ${isPinned ? 'fill-amber-400 text-amber-400' : 'text-slate-500 dark:text-slate-400'}`} />
              </button>
            </div>

            {(journey || route) && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {(journey ? [{ lineId: journey.lineId, stopIds: journey.stopIds }] : route!.legs).map((leg, k) => {
                  const ls = lineStyleOf(leg.stopIds);
                  return (
                    <React.Fragment key={k}>
                      {k > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
                      <span className="px-2.5 py-1 rounded-full text-xs font-black" style={{ backgroundColor: ls.color, color: ls.ink }}>
                        {lineLabel(leg.lineId)}
                      </span>
                    </React.Fragment>
                  );
                })}
                <span className="ml-1 text-sm font-semibold text-slate-500 dark:text-slate-400">
                  {journey
                    ? L(`${Math.ceil(journey.travelTimeSec / 60)} 分鐘 · 經 ${journey.stopNames.length - 1} 站`, `${Math.ceil(journey.travelTimeSec / 60)} min · ${journey.stopNames.length - 1} stops`)
                    : L(`${Math.ceil(route!.totalTimeSec / 60)} 分鐘 · 轉乘 ${route!.transferCount} 次`, `${Math.ceil(route!.totalTimeSec / 60)} min · ${route!.transferCount} transfer${route!.transferCount === 1 ? '' : 's'}`)}
                </span>
              </div>
            )}

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 mr-1">{L('票價', 'Fare')}</span>
              {primaryFare ? (
                <>
                  <span className="text-2xl font-black tabular-nums text-slate-900 dark:text-white">NT${primaryFare.price}</span>
                  <span className="text-sm font-bold text-slate-500 dark:text-slate-400">{fareLabel(primaryFare) || L('全票', 'Adult')}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigator.clipboard.writeText(String(primaryFare.price));
                      setCopiedPrimary(true);
                      setTimeout(() => setCopiedPrimary(false), 2000);
                    }}
                    aria-label={L('複製票價', 'Copy fare')}
                    title={L('複製票價', 'Copy fare')}
                    className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 grid place-items-center text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700"
                  >
                    {copiedPrimary ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </>
              ) : (
                <span className="text-sm font-semibold text-slate-500 dark:text-slate-400">{L('尚無票價資訊', 'No fare data')}</span>
              )}
              {otherFares.map((fare, i) => {
                const labelStr = `${fare.category}-${i}`;
                const isCopied = copiedOtherLabel === labelStr;
                return (
                  <button
                    key={labelStr}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigator.clipboard.writeText(String(fare.price));
                      setCopiedOtherLabel(labelStr);
                      setTimeout(() => setCopiedOtherLabel(null), 2000);
                    }}
                    title={L(`點擊複製 ${fareLabel(fare)} 票價`, `Click to copy ${fareLabel(fare)} fare`)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[13px] font-bold transition-colors ${
                      isCopied
                        ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    <span className="font-semibold opacity-80">{fareLabel(fare)}</span>
                    <span className="font-black tabular-nums">${fare.price}</span>
                    {isCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3 opacity-50" />}
                  </button>
                );
              })}
            </div>
          </div>

          {journey ? (
            departures.length > 0 ? (
              <>
                <h3 className="mb-3 px-1 text-[11px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500">
                  {L(`近期班次 · ${departures.length} 班`, `Upcoming · ${departures.length}`)}
                </h3>
                <div className="flex flex-col gap-3">
                  {departures.slice(0, visibleCount).map((d) => {
                    const key = `${d.departureTime}-${d.seq}`;
                    const isExpanded = expandedDeparture === key;
                    const isExpress = d.trainType === 2;
                    const ride = journey.ridesByTrainType?.[d.trainType] ?? journey;
                    const jl = lineStyleOf(journey.stopIds);
                    const minsToGo = minutesUntil(d.departureTime, taipeiNow.nowMin);
                    return (
                      <div
                        key={key}
                        className={`w-full rounded-3xl border bg-white dark:bg-slate-900 shadow-sm transition-all duration-300 overflow-hidden ${
                          isExpanded ? 'border-cyan-200 dark:border-cyan-800 shadow-md' : 'border-slate-100 dark:border-slate-800 hover:border-slate-200 dark:hover:border-slate-700 hover:shadow-md'
                        }`}
                      >
                        <button
                          onClick={async () => {
                            if (!isExpanded) {
                              setExpandedDeparture(key);
                              setLoadingLiveBoard(true);
                              try {
                                const [board, positions] = await Promise.all([
                                  getMetroLiveBoard(system, originId),
                                  getMetroLivePosition(system),
                                ]);
                                setLiveBoard(board.filter(b => b.DestinationStationID === d.destId));
                                setLivePositions(positions);
                              } catch (e) {
                                console.error(e);
                              } finally {
                                setLoadingLiveBoard(false);
                              }
                            } else {
                              setExpandedDeparture(null);
                            }
                          }}
                          className="w-full text-left p-4 sm:px-5 cursor-pointer select-none flex flex-col gap-3"
                        >
                          {/* Heading — same layout as an arrivals-board direction card */}
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-8 h-8 shrink-0 rounded-full grid place-items-center" style={{ backgroundColor: jl.color, color: jl.ink }}>
                              <ArrowRight className="w-4 h-4 stroke-[3]" />
                            </span>
                            <span className="text-lg font-black text-slate-900 dark:text-white truncate">{L(`往 ${d.destName}`, `To ${d.destName}`)}</span>
                            {isExpress && (
                              <span className="shrink-0 px-2 py-0.5 rounded-md text-[11px] font-black bg-[#feebd6] text-[#d85e01]">
                                {metroTrainTypeLabel(d.trainType, zh)}
                              </span>
                            )}
                            {originPlatform && (
                              <span className="ml-auto shrink-0 px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-black">
                                {L(`${originPlatform} 號月台`, `Platform ${originPlatform}`)}
                              </span>
                            )}
                          </div>

                          <div className="flex items-end justify-between gap-3">
                            <span className="flex items-baseline gap-2 min-w-0 text-slate-900 dark:text-white">
                              <span className="text-4xl sm:text-5xl font-black tracking-tighter tabular-nums leading-none">{d.departureTime}</span>
                              <span className="text-base font-black text-slate-400 dark:text-slate-500 tabular-nums">→ {d.arrivalTime}</span>
                            </span>
                            <div className="flex flex-col items-end gap-1 min-w-0 text-right">
                              <LivePill live={false} zh={zh} />
                              {minsToGo !== null && minsToGo >= 0 && (
                                <span className="text-[13px] font-bold text-slate-700 dark:text-slate-200">
                                  {minsToGo === 0 ? L('即將發車', 'Departing now') : L(`約 ${minsToGo} 分後發車`, `in ~${minsToGo} min`)}
                                </span>
                              )}
                              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 truncate max-w-full">
                                {lineLabel(journey.lineId)} · {Math.ceil(d.rideSec / 60)} {L('分鐘', 'min')} · {journey.ridesByTrainType ? metroTrainTypeLabel(d.trainType, zh) : L('直達', 'Direct')}
                              </span>
                            </div>
                          </div>

                          <JourneyProgressBar
                            departureTime={d.departureTime}
                            arrivalTime={d.arrivalTime}
                            zh={zh}
                            originName={getStationName(stations.find(s => s.StationID === originId)) || originId}
                            destName={getStationName(stations.find(s => s.StationID === destId)) || destId}
                          />

                          <span className="flex items-center justify-center gap-1 text-[0.625rem] font-bold text-slate-400 dark:text-slate-500">
                            {isExpanded ? L('收合詳情', 'Hide details') : L('查看詳情', 'View details')}
                            <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`} />
                          </span>
                        </button>

                        {isExpanded && (
                          <div className="px-4 sm:px-5 pb-5 animate-in slide-in-from-top-2 fade-in duration-200">
                            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-col gap-4">
                              {/* Category tabs selection for Metro Search detail card */}
                              {renderMetroDetailTabBar()}

                              {metroDetailTab === 'stops' ? (
                                <div className="flex flex-col gap-4">
                                  {/* Live board */}
                                  <div>
                                    <h4 className="mb-2 text-[10px] font-black uppercase tracking-widest text-slate-400">
                                      {L('即時看板', 'Live Board')}
                                    </h4>
                                    {loadingLiveBoard ? (
                                      <div className="flex items-center gap-2 text-sm text-slate-500 py-2">
                                        <div className="w-4 h-4 border-2 border-cyan-500/30 border-t-cyan-500 rounded-full animate-spin" />
                                        {L('載入即時看板...', 'Loading live board...')}
                                      </div>
                                    ) : liveBoard.length > 0 ? (
                                      <div className="flex flex-col gap-2">
                                        {liveBoard.map((lb, i) => (
                                          <div key={i} className="flex items-center gap-3 px-3.5 py-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50">
                                            <span className="text-sm font-bold text-slate-700 dark:text-slate-200 truncate">
                                              {L(`往 ${lb.DestinationStationName.Zh_tw || ''}`, `To ${lb.DestinationStationName.En || lb.DestinationStationName.Zh_tw || ''}`)}
                                            </span>
                                            <span className="ml-auto flex items-center gap-2 shrink-0">
                                              {lb.EstimateTime <= 0 ? (
                                                <span className="px-2.5 py-0.5 rounded-full bg-rose-50 dark:bg-rose-500/10 text-rose-600 dark:text-rose-400 text-sm font-black animate-pulse">
                                                  {L('進站中', 'Arriving')}
                                                </span>
                                              ) : (
                                                <span className="text-lg font-black tabular-nums text-slate-900 dark:text-white">
                                                  {lb.EstimateTime} <span className="text-xs font-black text-slate-500 dark:text-slate-400">{L('分', 'min')}</span>
                                                </span>
                                              )}
                                              <LivePill live zh={zh} />
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    ) : (
                                      <div className="text-sm text-slate-500 py-2">
                                        {L('目前無即時動態資料', 'No live data available at the moment.')}
                                      </div>
                                    )}
                                  </div>

                                  {/* Stop sequence */}
                                  <div>
                                    <div className="flex items-center justify-between mb-3">
                                      <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                                        {L('停靠資訊', 'Stops')}
                                      </h4>
                                      {livePositions.some(lp => journey.stopIds.includes(lp.stationId)) && (
                                        <span className="flex items-center gap-1 text-[11px] font-black text-emerald-700 dark:text-emerald-400">
                                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                          {L('即時列車位置', 'Live positions')}
                                        </span>
                                      )}
                                    </div>
                                    <div className="relative px-1">
                                      {ride.stopIds.map((sid, i) => {
                                        const name = ride.stopNames[i];
                                        const isOrigin = i === 0;
                                        const isDest = i === ride.stopIds.length - 1;
                                        const clock = addMinutesToHHMM(d.departureTime, ride.stopOffsetsSec[i]);
                                        const liveHere = livePositions.some(lp =>
                                          lp.stationId === sid && (!lp.lineId || !journey.lineId || lp.lineId === journey.lineId));
                                        const ic = (!isOrigin && !isDest) ? interchangeInfo.get(sid) : undefined;
                                        return (
                                          <div key={`${sid}-${i}`} className="flex items-stretch gap-3 relative">
                                            {/* Timeline column */}
                                            <div className="flex flex-col items-center w-5 shrink-0 relative">
                                              {!isOrigin && <div className="w-[3px] h-1/2 absolute top-0 opacity-60" style={{ backgroundColor: jl.color }} />}
                                              {!isDest && <div className="w-[3px] h-1/2 absolute bottom-0 opacity-60" style={{ backgroundColor: jl.color }} />}
                                              <div
                                                className={`relative z-10 mt-[18px] w-3 h-3 rounded-full border-2 transition-all ${
                                                  liveHere ? 'bg-cyan-500 border-white dark:border-slate-900 ring-4 ring-cyan-400/30 scale-125 animate-pulse' :
                                                  (isOrigin || isDest) ? 'bg-amber-400 border-white dark:border-slate-900' : 'bg-white dark:bg-slate-900'
                                                }`}
                                                style={liveHere || isOrigin || isDest ? undefined : { borderColor: jl.color }}
                                              />
                                            </div>
                                            {/* Content column */}
                                            <div className={`flex flex-1 items-center justify-between gap-2 py-2.5 border-b border-slate-100 dark:border-slate-800 min-w-0 ${
                                              liveHere ? 'bg-cyan-50/70 dark:bg-cyan-950/30 -mx-2 px-2 rounded-xl border-transparent' : ''
                                            }`}>
                                              <div className="flex min-w-0 flex-col gap-0.5">
                                                <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                                <span className={`text-sm sm:text-base font-black tracking-tight truncate ${
                                                  liveHere ? 'text-cyan-700 dark:text-cyan-300' :
                                                  (isOrigin || isDest) ? 'text-amber-600 dark:text-amber-400' : 'text-slate-800 dark:text-slate-100'
                                                }`}>{name}</span>
                                                {liveHere && (
                                                  <span className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[9px] font-black uppercase tracking-widest animate-pulse">
                                                    <TramFront className="w-3 h-3" />{L('列車', 'Train')}
                                                  </span>
                                                )}
                                                {(isOrigin || isDest) && (
                                                  <span className="px-1.5 py-0.5 rounded bg-amber-400/15 text-amber-600 dark:text-amber-400 text-[9px] font-black uppercase tracking-widest">
                                                    {isOrigin ? L('起點', 'Origin') : L('終點', 'Dest')}
                                                  </span>
                                                )}
                                                {isOrigin && originPlatform && (
                                                  <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[9px] font-black uppercase tracking-widest">
                                                    {L(`月台 ${originPlatform}`, `Platform ${originPlatform}`)}
                                                  </span>
                                                )}
                                                  {ic && (ic.lines.size > 0 || (Number.isFinite(ic.sec) && ic.sec > 0)) && (
                                                  <button
                                                    type="button"
                                                    title={ic.desc || undefined}
                                                    onClick={(e) => { e.stopPropagation(); if (sid) setTransferPopup({ stationId: sid, stationName: name }); }}
                                                    className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700/70 text-slate-600 dark:text-slate-300 text-[9px] font-black uppercase tracking-widest cursor-pointer hover:bg-slate-300/80 dark:hover:bg-slate-600/80 hover:text-slate-800 dark:hover:text-white transition-colors"
                                                  >
                                                    <ArrowRightLeft className="w-2.5 h-2.5" />
                                                    {L('轉乘', 'Transfer')}
                                                    {ic.lines.size > 0 ? ` ${[...ic.lines].map(c => lineLabel(c)).join('/')}` : ''}
                                                    {Number.isFinite(ic.sec) && ic.sec > 0 ? ` · ${Math.ceil(ic.sec / 60)}${L('分', 'm')}` : ''}
                                                  </button>
                                                  )}
                                                </div>
                                                {renderMetroFootfall(name, clock, d.departureTime)}
                                              </div>
                                              <span className="font-mono font-bold tabular-nums text-xs sm:text-sm text-slate-500 dark:text-slate-400 shrink-0">{clock}</span>
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                </div>
                              ) : metroDetailTab === 'youbike' ? (
                                /* YOUBIKE TAB CONTENT — 起點站與終點站各自最近的 YouBike */
                                renderMetroYouBikeTab()
                              ) : (
                                /* STATION/BUS TAB CONTENT */
                                renderMetroBusTab()
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                {departures.length > visibleCount && (
                  <button
                    onClick={() => setVisibleCount(v => v + 10)}
                    className="mt-3 w-full py-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-cyan-700 dark:text-cyan-400 font-bold text-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                  >
                    {L(`查看更多 (+${Math.min(10, departures.length - visibleCount)})`, `Show more (+${Math.min(10, departures.length - visibleCount)})`)}
                  </button>
                )}
              </>
            ) : (
              <>
                <h3 className="mb-3 px-1 text-[11px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500">
                  {L(`建議路線 · ${sameLineRideStopCount} 站 · 直達`, `Suggested Route · ${sameLineRideStopCount} stops · Direct`)}
                </h3>
                <div className="rounded-3xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-4 sm:p-5">
                  <div className="mb-4 flex items-start gap-3 rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 p-3">
                    <AlertCircle className="mt-0.5 w-4 h-4 shrink-0 text-amber-500" />
                    <p className="text-xs sm:text-sm font-semibold leading-relaxed text-amber-700 dark:text-amber-300/90">
                      {noTimesNotice}
                    </p>
                  </div>

                  <div className="relative pl-1">
                    {journey.stopIds.map((sid, i) => {
                      const name = journey.stopNames[i];
                      const isOrigin = i === 0;
                      const isDest = i === journey.stopIds.length - 1;
                      const ic = (!isOrigin && !isDest) ? interchangeInfo.get(sid) : undefined;
                      return (
                        <div key={`${sid}-${i}`} className="flex items-stretch gap-3">
                          <div className="flex flex-col items-center w-5 shrink-0 relative">
                            {!isOrigin && <div className="w-[3px] h-1/2 absolute top-0 opacity-60" style={{ backgroundColor: lineStyleOf(journey.stopIds).color }} />}
                            {!isDest && <div className="w-[3px] h-1/2 absolute bottom-0 opacity-60" style={{ backgroundColor: lineStyleOf(journey.stopIds).color }} />}
                            <div
                              className={`relative z-10 mt-[18px] w-3 h-3 rounded-full border-2 ${
                                (isOrigin || isDest) ? 'bg-amber-400 border-white dark:border-slate-900' : 'bg-white dark:bg-slate-900'
                              }`}
                              style={isOrigin || isDest ? undefined : { borderColor: lineStyleOf(journey.stopIds).color }}
                            />
                          </div>
                          <div className="flex flex-1 items-center justify-between gap-2 py-2.5 border-b border-slate-100 dark:border-white/5 min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                              <span className={`text-sm sm:text-base font-black truncate ${
                                (isOrigin || isDest) ? 'text-amber-600 dark:text-amber-400' : 'text-slate-800 dark:text-slate-100'
                              }`}>{name}</span>
                              {(isOrigin || isDest) && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-400/15 text-amber-600 dark:text-amber-400 text-[9px] font-black uppercase tracking-widest">
                                  {isOrigin ? L('起點', 'Origin') : L('終點', 'Dest')}
                                </span>
                              )}
                              {isOrigin && originPlatform && (
                                <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[9px] font-black uppercase tracking-widest">
                                  {L(`月台 ${originPlatform}`, `Platform ${originPlatform}`)}
                                </span>
                              )}
                              {ic && (ic.lines.size > 0 || (Number.isFinite(ic.sec) && ic.sec > 0)) && (
                                <button
                                  type="button"
                                  title={ic.desc || undefined}
                                  onClick={(e) => { e.stopPropagation(); if (sid) setTransferPopup({ stationId: sid, stationName: name }); }}
                                  className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700/70 text-slate-600 dark:text-slate-300 text-[9px] font-black uppercase tracking-widest cursor-pointer hover:bg-slate-300/80 dark:hover:bg-slate-600/80 hover:text-slate-800 dark:hover:text-white transition-colors"
                                >
                                  <ArrowRightLeft className="w-2.5 h-2.5" />
                                  {L('轉乘', 'Transfer')}
                                  {ic.lines.size > 0 ? ` ${[...ic.lines].map(c => lineLabel(c)).join('/')}` : ''}
                                  {Number.isFinite(ic.sec) && ic.sec > 0 ? ` · ${Math.ceil(ic.sec / 60)}${L('分', 'm')}` : ''}
                                </button>
                              )}
                            </div>
                            <span className="font-mono font-bold tabular-nums text-xs sm:text-sm text-slate-500 dark:text-slate-400 shrink-0">
                              +{Math.ceil(journey.stopOffsetsSec[i] / 60)} {L('分', 'm')}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )
          ) : route ? (
            routeDepartures.length > 0 ? (
              <>
                <h3 className="mb-3 px-1 text-[11px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500">
                  {L(`近期班次 · ${routeDepartures.length} 班 · 轉乘 ${route.transferCount} 次`, `Upcoming · ${routeDepartures.length} · ${route.transferCount} transfer${route.transferCount === 1 ? '' : 's'}`)}
                </h3>
                {untimedLineIds.length > 0 && (
                  <p className="mb-3 px-1 text-xs font-semibold leading-relaxed text-amber-700 dark:text-amber-300/90">
                    {L(`${untimedLineNames}沒有時刻表資料，轉乘後請依現場班次，總時間未含候車。${untimedHeadwayText}`,
                       `No timetable data for ${untimedLineNames}: take the next train on site after transferring. Total time leaves out the wait.${untimedHeadwayText}`)}
                  </p>
                )}
                <div className="flex flex-col gap-3">
                  {routeDepartures.slice(0, routeVisibleCount).map((rd) => {
                    const key = `${rd.departureTime}-${rd.seq}`;
                    const isExpanded = expandedRouteDep === key;
                    const firstLeg = lineStyleOf(route.legs[0]?.stopIds);
                    const minsToGo = minutesUntil(rd.departureTime, taipeiNow.nowMin);
                    return (
                      <div
                        key={key}
                        className={`rounded-3xl border bg-white dark:bg-slate-900 shadow-sm overflow-hidden transition-all duration-300 ${
                          isExpanded
                            ? 'border-cyan-200 dark:border-cyan-800 shadow-md'
                            : 'border-slate-100 dark:border-slate-800 hover:border-slate-200 dark:hover:border-slate-700 hover:shadow-md'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedRouteDep(isExpanded ? null : key)}
                          className="w-full text-left p-4 sm:px-5 cursor-pointer select-none flex flex-col gap-3"
                        >
                          {/* Heading — same layout as an arrivals-board direction card */}
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-8 h-8 shrink-0 rounded-full grid place-items-center" style={{ backgroundColor: firstLeg.color, color: firstLeg.ink }}>
                              <ArrowRight className="w-4 h-4 stroke-[3]" />
                            </span>
                            <span className="text-lg font-black text-slate-900 dark:text-white truncate">
                              {L(`往 ${getStationName(destStation)}`, `To ${getStationName(destStation)}`)}
                            </span>
                            <span className="ml-auto shrink-0 px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs font-black">
                              {L(`轉乘 ${route.transferCount} 次`, `${route.transferCount} transfer${route.transferCount === 1 ? '' : 's'}`)}
                            </span>
                          </div>

                          <div className="flex items-end justify-between gap-3">
                            <span className="flex items-baseline gap-2 min-w-0 text-slate-900 dark:text-white">
                              <span className="text-4xl sm:text-5xl font-black tracking-tighter tabular-nums leading-none">{rd.departureTime}</span>
                              {rd.arrivalTime && (
                                <span className="text-base font-black text-slate-400 dark:text-slate-500 tabular-nums">→ {rd.arrivalTime}</span>
                              )}
                            </span>
                            <div className="flex flex-col items-end gap-1 min-w-0 text-right">
                              <LivePill live={false} zh={zh} />
                              {minsToGo !== null && minsToGo >= 0 && (
                                <span className="text-[13px] font-bold text-slate-700 dark:text-slate-200">
                                  {minsToGo === 0 ? L('即將發車', 'Departing now') : L(`約 ${minsToGo} 分後發車`, `in ~${minsToGo} min`)}
                                </span>
                              )}
                              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                                {rd.arrivalTime
                                  ? `${Math.round(rd.totalTimeSec / 60)} ${L('分鐘', 'min')}`
                                  : L(`約 ${Math.ceil(rd.totalTimeSec / 60)} 分鐘＋候車`, `~${Math.ceil(rd.totalTimeSec / 60)} min + wait`)}
                              </span>
                            </div>
                          </div>

                          {/* One segment per leg in that leg's line colour, sized by ride time; a ring marks each transfer */}
                          <div className="w-full flex items-center">
                            {route.legs.map((leg, k) => {
                              const ls = lineStyleOf(leg.stopIds);
                              return (
                                <React.Fragment key={k}>
                                  {k > 0 && (
                                    <span className="w-3 h-3 shrink-0 rounded-full bg-white dark:bg-slate-900 border-[3px] border-slate-700 dark:border-slate-200" />
                                  )}
                                  <span
                                    className={`h-1.5 min-w-3 ${k === 0 ? 'rounded-l-full' : ''} ${k === route.legs.length - 1 ? 'rounded-r-full' : ''}`}
                                    style={{ backgroundColor: ls.color, flexGrow: Math.max(1, leg.rideTimeSec), flexBasis: 0 }}
                                  />
                                </React.Fragment>
                              );
                            })}
                          </div>

                          {/* Per-leg schedule breakdown */}
                          <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center gap-x-1.5 gap-y-1 flex-wrap text-[0.6875rem] font-semibold text-slate-500 dark:text-slate-400">
                            {rd.legs.map((lg, k) => (
                              <React.Fragment key={k}>
                                {k > 0 && (
                                  <span className="flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300">
                                    <ArrowRightLeft className="w-3 h-3 shrink-0" />
                                    {route.transfers[k - 1]?.stationName ?? ''}
                                    {route.transfers[k - 1]?.sameLine
                                      ? ` · ${L('同線換車', 'change trains')}`
                                      : ` · ${L('步行', 'walk')} ${Math.ceil((route.transfers[k - 1]?.transferTimeSec ?? 0) / 60)}${L('分', 'm')}`}
                                    {lg.waitSec > 0 ? ` · ${L('候車', 'wait')} ${Math.ceil(lg.waitSec / 60)}${L('分', 'm')}` : ''}
                                  </span>
                                )}
                                <span
                                  className="px-2 py-0.5 rounded-full font-black tracking-wide"
                                  style={{ backgroundColor: lineStyleOf(route.legs[k]?.stopIds).color, color: lineStyleOf(route.legs[k]?.stopIds).ink }}
                                >
                                  {lineLabel(route.legs[k]?.lineId ?? '')}
                                </span>
                                <span className="tabular-nums font-bold text-slate-700 dark:text-slate-200">
                                  {lg.departureTime
                                    ? `${lg.departureTime}→${lg.arrivalTime}`
                                    : L(`依現場班次 · 車程約 ${Math.ceil((route.legs[k]?.rideTimeSec ?? 0) / 60)} 分`, `Next train on site · ~${Math.ceil((route.legs[k]?.rideTimeSec ?? 0) / 60)} min ride`)}
                                </span>
                                <span className="opacity-80 truncate max-w-[9rem]">{L(`往${lg.destName}`, `to ${lg.destName}`)}</span>
                              </React.Fragment>
                            ))}
                          </div>

                          <div className="flex items-center justify-center gap-1 text-[0.625rem] font-bold text-slate-400 dark:text-slate-500">
                            {isExpanded ? L('收合詳情', 'Hide details') : L('查看詳情', 'View details')}
                            <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`} />
                          </div>
                        </button>

                        {/* Detail card: route diagram + nearby bus / YouBike tabs (mirrors TRA/THSR detail card) */}
                        {isExpanded && (
                          <div className="px-4 sm:px-5 pb-5 animate-in fade-in slide-in-from-top-2 duration-300">
                            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-col gap-4">
                              {renderMetroDetailTabBar()}
                              {metroDetailTab === 'stops' ? (
                                renderRouteLegDiagram(route, rd)
                              ) : metroDetailTab === 'youbike' ? (
                                renderMetroYouBikeTab()
                              ) : (
                                renderMetroBusTab()
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {routeDepartures.length > routeVisibleCount && (
                    <button
                      onClick={() => setRouteVisibleCount(v => v + 8)}
                      className="w-full py-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-cyan-700 dark:text-cyan-400 font-bold text-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                    >
                      {L(`查看更多 (+${Math.min(8, routeDepartures.length - routeVisibleCount)})`, `Show more (+${Math.min(8, routeDepartures.length - routeVisibleCount)})`)}
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <h3 className="mb-3 px-1 text-[11px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500">
                  {L(`建議路線 · ${routeRideStopCount} 站 · 轉乘 ${route.transferCount} 次`, `Suggested Route · ${routeRideStopCount} stops · ${route.transferCount} transfer${route.transferCount === 1 ? '' : 's'}`)}
                </h3>
                <div className="rounded-3xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-4 sm:p-5">
                  <div className="mb-4 flex items-start gap-3 rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 p-3">
                    <AlertCircle className="mt-0.5 w-4 h-4 shrink-0 text-amber-500" />
                    <p className="text-xs sm:text-sm font-semibold leading-relaxed text-amber-700 dark:text-amber-300/90">
                      {noTimesNotice}
                    </p>
                  </div>
                  {renderRouteLegDiagram(route)}
                </div>
              </>
            )
          ) : (
            <div className="flex flex-col items-center justify-center p-6 bg-amber-50 dark:bg-amber-900/10 border border-amber-200 dark:border-amber-800/30 rounded-2xl text-center gap-3">
              <AlertCircle className="w-8 h-8 text-amber-500" />
              <div>
                <h4 className="font-bold text-amber-700 dark:text-amber-500 mb-1">
                  {stationsWithoutTimes.length > 0 ? L('暫時無法計算這段路線', 'Route unavailable for now') : L('查無路線', 'No Route Found')}
                </h4>
                <p className="text-sm text-amber-600/80 dark:text-amber-400/80 max-w-sm">
                  {stationsWithoutTimes.length > 0
                    ? L(`「${stationsWithoutTimes.join('」「')}」目前沒有 TDX 站間行駛資料（通常是新通車的車站，資料尚未更新），所以算不出路線與行車時間；上方票價仍可參考。資料更新後會自動恢復。`,
                        `TDX has no station-to-station travel times for ${stationsWithoutTimes.join(', ')} yet (usually a newly opened station), so the route and travel time can't be computed. The fare above still applies; this resolves itself once the data is updated.`)
                    : L('此區間無法在系統內轉乘，請改用「規劃」功能查詢跨運具路線。', 'No in-system transfer route for this segment. Try the "Plan" tab for multimodal routing.')}
                </p>
              </div>
            </div>
          )}
        </section>,
        resultsMount
      )}

      {/* Station Picker Modal */}
      {pickerType && createPortal(
        <div 
          className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/80 backdrop-blur-md p-4 sm:p-6"
          onClick={() => setPickerType(null)}
        >
          <div 
            onClick={e => e.stopPropagation()}
            className="w-full max-w-4xl max-h-[85dvh] flex flex-col bg-white dark:bg-slate-900 rounded-3xl sm:rounded-[2.5rem] shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200"
          >
            <div className="flex items-center justify-between p-5 border-b border-slate-100 dark:border-slate-800">
              <h3 className="font-bold text-lg text-slate-800 dark:text-slate-100 flex items-center gap-2">
                <TramFront className="w-5 h-5 text-cyan-500" />
                {pickerType === 'origin' ? (metroMode === 'board' ? L('選擇車站', 'Choose Station') : L('選擇起點', 'Choose Origin')) : L('選擇終點', 'Choose Destination')}
              </h3>
              <button 
                onClick={() => setPickerType(null)}
                className="p-2 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-4 border-b border-slate-100 dark:border-slate-800 space-y-3">
              <div className="relative">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  value={modalSearch}
                  onChange={(e) => setModalSearch(e.target.value)}
                  placeholder={L('搜尋車站 (可用語音)', 'Search station (Voice supported)')}
                  className="w-full pl-11 pr-12 py-3 bg-slate-100/80 dark:bg-slate-800/80 rounded-2xl text-base outline-none focus:ring-2 focus:ring-cyan-400/50 transition-all shadow-inner"
                />
                <button
                  onClick={startVoiceSearch}
                  className={`absolute right-3 top-1/2 -translate-y-1/2 p-2 rounded-full transition-all ${
                    isListening ? 'bg-rose-100 text-rose-500 animate-pulse' : 'bg-slate-200/50 dark:bg-slate-700/50 text-slate-500 hover:text-cyan-600 dark:hover:text-cyan-400'
                  }`}
                  title={L('語音輸入', 'Voice Search')}
                >
                  <Mic className="w-4 h-4" />
                </button>
              </div>
              <button
                onClick={useCurrentLocation}
                className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-cyan-50 dark:bg-cyan-500/10 text-cyan-700 dark:text-cyan-400 font-semibold transition hover:bg-cyan-100 dark:hover:bg-cyan-500/20"
              >
                <Navigation className="w-4 h-4" /> {L('使用目前位置', 'Use current location')}
              </button>
            </div>

            <div className="flex flex-col sm:flex-row flex-1 min-h-0">
              {/* Left Sidebar - Systems */}
              <div className="w-full sm:w-1/3 md:w-1/4 flex-shrink-0 border-b sm:border-b-0 sm:border-r border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 p-2 sm:p-4 overflow-y-auto soft-scrollbar flex sm:flex-col gap-1 sm:gap-2">
                {METRO_SYSTEMS.map(sys => (
                  <button
                    key={sys.code}
                    onClick={() => {
                      setModalSystem(sys.code);
                      setModalSearch('');
                    }}
                    className={`px-4 py-3 rounded-2xl text-sm font-bold transition-all whitespace-nowrap sm:whitespace-normal text-left ${
                      modalSystem === sys.code
                        ? 'bg-cyan-100 dark:bg-cyan-900/40 text-cyan-700 dark:text-cyan-400 shadow-sm ring-1 ring-cyan-200 dark:ring-cyan-800'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-white dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    {zh ? sys.zh : sys.en}
                  </button>
                ))}
              </div>
              
              {/* Right Content — line filter + stations in line order */}
              {(() => {
                const q = modalSearch.trim().toLowerCase();
                const searching = q !== '';
                const matches = (s: MetroStation) =>
                  getStationName(s).toLowerCase().includes(q) ||
                  (s.StationName.Zh_tw || '').includes(modalSearch.trim()) ||
                  (s.StationName.En || '').toLowerCase().includes(q) ||
                  s.StationID.toLowerCase().includes(q);
                // Search spans every line (the filter chips are for browsing);
                // otherwise show the picked line, or all lines grouped.
                const visibleGroups = searching
                  ? modalLineGroups
                      .map(g => ({ ...g, stations: g.stations.filter(matches) }))
                      .filter(g => g.stations.length > 0)
                  : modalLine
                    ? modalLineGroups.filter(g => g.code === modalLine)
                    : modalLineGroups;

                return (
                  <div className="w-full sm:w-2/3 md:w-3/4 flex flex-col min-h-0">
                    {/* Line chips — a single-line system has nothing to choose */}
                    {modalLineGroups.length > 1 && !searching && (
                      <div className="flex sm:flex-wrap gap-1.5 overflow-x-auto sm:overflow-visible soft-scrollbar px-2 sm:px-4 pt-2 sm:pt-4 pb-2 shrink-0">
                        <button
                          onClick={() => setModalLine('')}
                          className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border transition-all ${
                            modalLine === ''
                              ? 'bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 border-transparent'
                              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-400'
                          }`}
                        >
                          {L('全部', 'All')}
                          <span className="tabular-nums opacity-60">{modalStations.length}</span>
                        </button>
                        {modalLineGroups.map(g => {
                          const color = metroLineColor(modalSystem, g.code);
                          const active = modalLine === g.code;
                          return (
                            <button
                              key={g.code}
                              onClick={() => setModalLine(g.code)}
                              style={active
                                ? { backgroundColor: color, borderColor: color, color: metroLineInkColor(modalSystem, g.code) }
                                : { borderColor: `${color}59` }}
                              className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border transition-all ${
                                active ? 'shadow-sm' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                              }`}
                            >
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-black/10"
                                style={{ backgroundColor: active ? 'currentColor' : color }}
                              />
                              <span className="whitespace-nowrap">{metroLineLabel(modalSystem, g.code, zh)}</span>
                              <span className="tabular-nums opacity-60">{g.stations.length}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div className="flex-1 overflow-y-auto soft-scrollbar px-2 sm:px-4 pb-4 pt-2">
                      {visibleGroups.length === 0 ? (
                        <p className="py-12 text-center text-sm text-slate-400">
                          {L('查無車站', 'No stations found')}
                        </p>
                      ) : visibleGroups.map(group => {
                        const color = metroLineColor(modalSystem, group.code);
                        const lineName = metroLineLabel(modalSystem, group.code, zh);
                        const head = getStationName(group.stations[0]);
                        const tail = getStationName(group.stations[group.stations.length - 1]);
                        return (
                          <section key={group.code} className="mb-5 last:mb-0">
                            {/* Header doubles as the "you are on this line" cue and,
                                via the termini, tells riders which way the list runs. */}
                            <div className="sticky top-0 z-10 -mx-2 sm:-mx-4 px-2 sm:px-4 py-1.5 bg-white/95 dark:bg-slate-900/95 backdrop-blur flex items-center gap-2">
                              <span className="w-1.5 h-4 rounded-full shrink-0" style={{ backgroundColor: color }} />
                              <span className="text-xs font-black text-slate-700 dark:text-slate-200 whitespace-nowrap">{lineName}</span>
                              {!searching && head && tail && (
                                <span className="text-[10px] text-slate-400 truncate">{head} ⇄ {tail}</span>
                              )}
                              <span className="ml-auto text-[10px] font-bold tabular-nums text-slate-400 shrink-0">{group.stations.length}</span>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 mt-2">
                              {group.stations.map(s => {
                                const name = getStationName(s);
                                const isSelected = pickerType === 'origin' ? s.StationID === originId : s.StationID === destId;
                                const isOtherEndpoint = metroMode === 'od' && (pickerType === 'origin' ? s.StationID === destId : s.StationID === originId);

                                return (
                                  <button
                                    key={s.StationID}
                                    disabled={isOtherEndpoint && modalSystem === system}
                                    onClick={() => {
                                      userPickedOriginRef.current = true;
                                      if (modalSystem !== system) {
                                          setSystem(modalSystem);
                                          if (pickerType === 'origin') setDestId('');
                                          else setOriginId('');
                                      }
                                      if (pickerType === 'origin') {
                                        setOriginId(s.StationID);
                                        setNearestMeters(null);
                                        setBoardLine('');
                                        if (s.StationID === destId) setDestId('');
                                      } else setDestId(s.StationID);
                                      setPickerType(null);
                                      setHasSearched(false);
                                    }}
                                    style={{ borderLeftColor: color }}
                                    className={`
                                      p-3 rounded-2xl text-sm font-medium transition-all border border-l-4 text-left flex flex-col gap-1
                                      ${isOtherEndpoint && modalSystem === system ? 'opacity-30 cursor-not-allowed bg-slate-50 dark:bg-slate-800/50 border-transparent' :
                                        isSelected
                                          ? 'bg-cyan-50 dark:bg-cyan-900/20 border-cyan-200 dark:border-cyan-800 text-cyan-700 dark:text-cyan-400 shadow-sm'
                                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-cyan-300 hover:bg-cyan-50/30'
                                      }
                                    `}
                                  >
                                    <span className="truncate w-full">{name}</span>
                                    <span className="flex items-center gap-1 w-full text-[10px] text-slate-400">
                                      {searching && <span className="truncate">{lineName}</span>}
                                      <span className="font-mono opacity-60 ml-auto shrink-0">{s.StationID}</span>
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </section>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Station transfer info popup — opened by tapping a ⇄ badge on any stop timeline */}
      {transferPopup && createPortal(
        (() => {
          const seen = new Set<string>();
          const details = stationTransferDetails
            .filter(t => t.fromStationId === transferPopup.stationId)
            .filter(t => {
              const k = `${t.toLineId}|${t.description}`;
              if (seen.has(k)) return false;
              seen.add(k);
              return true;
            });
          const coveredLines = new Set(details.map(d => d.toLineId).filter(Boolean));
          const extraSeen = new Set<string>();
          const extras = lineTransferEdges.filter(e => {
            if (e.fromId !== transferPopup.stationId || !e.toLineId || coveredLines.has(e.toLineId)) return false;
            if (extraSeen.has(e.toLineId)) return false;
            extraSeen.add(e.toLineId);
            return true;
          });
          const stationMeta = stations.find(s => s.StationID === transferPopup.stationId);
          // KLRT packs "中文;English" into one address string.
          const pickAddr = (addr?: string) => {
            if (!addr) return '';
            const parts = addr.split(';');
            return ((zh ? parts[0] : (parts[1] ?? parts[0])) || '').trim();
          };
          const biText = (n: BiName) => biName(n, zh);
          const sectionTitle = (icon: React.ReactNode, label: string) => (
            <div className="mt-4 mb-2 flex items-center gap-1.5 text-[0.625rem] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500">
              {icon}{label}
            </div>
          );
          const amenityRow = (
            key: string,
            item: { name: BiName; floor: string; url: string; note: string },
            Icon: typeof Bike,
            iconCls: string,
            linkLabel: string,
          ) => (
            <div key={key} className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <Icon className={`w-3.5 h-3.5 shrink-0 ${iconCls}`} />
              <span className="font-bold">{biText(item.name)}</span>
              {item.floor && <span className="text-slate-400">{item.floor}</span>}
              {item.note && <span className="text-slate-500">{item.note}</span>}
              {item.url && (
                <a href={item.url} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex items-center gap-0.5 font-bold text-cyan-600 dark:text-cyan-400 hover:underline">
                  {linkLabel}<ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          );
          return (
            <div className="fixed inset-0 z-[110] flex items-end sm:items-center justify-center sm:p-4">
              <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => setTransferPopup(null)} />
              <div className="relative w-full sm:max-w-md max-h-[80dvh] overflow-y-auto soft-scrollbar bg-white dark:bg-slate-900 rounded-t-[2rem] sm:rounded-[2.5rem] p-6 sm:p-8 pb-[calc(1.5rem+env(safe-area-inset-bottom))] shadow-2xl border border-slate-100 dark:border-slate-800 animate-in fade-in slide-in-from-bottom-4 duration-300">
                <button
                  onClick={() => setTransferPopup(null)}
                  className="absolute top-5 right-5 p-2 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
                  aria-label={L('關閉', 'Close')}
                >
                  <X className="w-4 h-4" />
                </button>
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-cyan-100 dark:bg-cyan-500/15 flex items-center justify-center shrink-0">
                    <ArrowRightLeft className="w-5 h-5 text-cyan-600 dark:text-cyan-400" />
                  </div>
                  <div className="flex flex-col min-w-0">
                    <h4 className="text-lg font-black text-slate-900 dark:text-white tracking-tight truncate">{transferPopup.stationName}</h4>
                    <span className="text-[0.625rem] font-bold uppercase tracking-widest text-slate-400">{L('站內轉乘資訊', 'In-station transfers')}</span>
                  </div>
                </div>
                {/* Station facts — straight from the TDX Station dataset */}
                {stationMeta && (stationMeta.StationAddress || stationMeta.LocationCity || stationMeta.BikeAllowOnHoliday !== undefined) && (
                  <div className="mt-4 rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-100 dark:border-white/10 p-3.5 flex flex-col gap-1.5">
                    {(stationMeta.LocationCity || stationMeta.LocationTown) && (
                      <span className="text-[0.625rem] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500">
                        {(stationMeta.LocationCity ?? '') + (stationMeta.LocationTown ?? '')}
                      </span>
                    )}
                    {stationMeta.StationAddress && (
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 flex items-start gap-1.5">
                        <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-cyan-500" />
                        {pickAddr(stationMeta.StationAddress)}
                      </p>
                    )}
                    {stationMeta.BikeAllowOnHoliday !== undefined && (
                      <span className={`self-start px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-widest ${
                        stationMeta.BikeAllowOnHoliday
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                          : 'bg-slate-200/70 dark:bg-slate-700/70 text-slate-500 dark:text-slate-400'
                      }`}>
                        <Bike className="inline w-3 h-3 mr-1 -mt-0.5" />
                        {stationMeta.BikeAllowOnHoliday
                          ? L('假日可攜自行車進站', 'Bikes allowed on holidays')
                          : L('假日不開放攜自行車進站', 'No bikes on holidays')}
                      </span>
                    )}
                  </div>
                )}

                {/* Rail transfers (LineTransfer + StationTransfer walking directions) */}
                {(details.length > 0 || extras.length > 0) &&
                  sectionTitle(<ArrowRightLeft className="w-3 h-3" />, L('軌道轉乘', 'Rail transfers'))}
                <div className="flex flex-col gap-2.5">
                  {details.map((d, i) => (
                    <div key={`d-${i}`} className="rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-100 dark:border-white/10 p-3.5">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-md text-xs font-black tracking-widest bg-cyan-100 dark:bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 ring-1 ring-inset ring-cyan-500/20">
                          {d.toLineId ? lineLabel(d.toLineId) : L('轉乘', 'Transfer')}
                        </span>
                        {d.transferTimeSec > 0 && (
                          <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                            {L(`約 ${Math.ceil(d.transferTimeSec / 60)} 分鐘`, `~${Math.ceil(d.transferTimeSec / 60)} min`)}
                          </span>
                        )}
                      </div>
                      {d.description && (
                        <p className="mt-1.5 text-xs leading-relaxed whitespace-pre-line text-slate-600 dark:text-slate-300">{d.description}</p>
                      )}
                    </div>
                  ))}
                  {extras.map((e, i) => (
                    <div key={`e-${i}`} className="rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-100 dark:border-white/10 p-3.5 flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md text-xs font-black tracking-widest bg-cyan-100 dark:bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 ring-1 ring-inset ring-cyan-500/20">
                        {lineLabel(e.toLineId)}
                      </span>
                      <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                        {e.transferTimeSec !== METRO_TRANSFER_FALLBACK_SEC
                          ? L(`約 ${Math.ceil(e.transferTimeSec / 60)} 分鐘`, `~${Math.ceil(e.transferTimeSec / 60)} min`)
                          : L('轉乘時間依現場動線為準', 'Walk time varies on site')}
                      </span>
                    </div>
                  ))}
                  {details.length === 0 && extras.length === 0 &&
                    !(popupDetail && (popupDetail.airports.length || popupDetail.buses.length || popupDetail.bikes.length || popupDetail.parkings.length || popupDetail.interiorMaps.length)) && (
                    <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
                      {L('此站暫無詳細轉乘資訊。', 'No detailed transfer info for this station.')}
                    </p>
                  )}
                </div>

                {/* Airport hand-offs (StationTransfer) */}
                {popupDetail && popupDetail.airports.length > 0 && (
                  <>
                    {sectionTitle(<Plane className="w-3 h-3" />, L('機場轉乘', 'Airport transfer'))}
                    <div className="flex flex-col gap-2.5">
                      {popupDetail.airports.map((a, i) => (
                        <div key={`a-${i}`} className="rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-100 dark:border-white/10 p-3.5">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-xs text-slate-700 dark:text-slate-200">{biText(a.name)}</span>
                            {a.floor && <span className="text-[10px] font-bold text-slate-400">{a.floor}</span>}
                          </div>
                          {a.note && <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{a.note}</p>}
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {/* Bus routes at this station (StationTransfer — static route list, no ETAs) */}
                {popupDetail && popupDetail.buses.length > 0 && (
                  <>
                    {sectionTitle(<Bus className="w-3 h-3" />, L('公車轉乘路線', 'Bus connections'))}
                    <div className="flex flex-wrap gap-1.5">
                      {popupDetail.buses.slice(0, 16).map((b, i) => (
                        <span key={`b-${i}`} title={biText(b.operator) || undefined} className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                          {biText(b.routeName)}
                          {b.destination && <span className="ml-1 font-medium opacity-70">{b.destination}</span>}
                        </span>
                      ))}
                      {popupDetail.buses.length > 16 && (
                        <span className="px-2 py-1 text-[11px] font-bold text-slate-400">
                          +{popupDetail.buses.length - 16}
                        </span>
                      )}
                    </div>
                  </>
                )}

                {/* YouBike / parking hand-offs (StationTransfer) */}
                {popupDetail && (popupDetail.bikes.length > 0 || popupDetail.parkings.length > 0) && (
                  <>
                    {sectionTitle(<Car className="w-3 h-3" />, L('自行車與停車', 'Bike & parking'))}
                    <div className="flex flex-col gap-2">
                      {popupDetail.bikes.map((b, i) => amenityRow(`bk-${i}`, b, Bike, 'text-amber-500', L('官網', 'Site')))}
                      {popupDetail.parkings.map((p, i) => amenityRow(`pk-${i}`, p, Car, 'text-sky-500', L('資訊', 'Info')))}
                    </div>
                  </>
                )}

                {/* Interior station maps (official metro.taipei images) */}
                {popupDetail && popupDetail.interiorMaps.length > 0 && (
                  <>
                    {sectionTitle(<MapIcon className="w-3 h-3" />, L('車站平面圖', 'Station maps'))}
                    <div className="flex flex-col gap-1.5">
                      {popupDetail.interiorMaps.map((m, i) => (
                        <a
                          key={`m-${i}`}
                          href={m.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs font-bold text-cyan-600 dark:text-cyan-400 hover:underline"
                        >
                          <ExternalLink className="w-3 h-3 shrink-0" />
                          {biText(m.name) || L('車站平面圖', 'Station map')}
                        </a>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          );
        })(),
        document.body
      )}
    </div>
  );
}
