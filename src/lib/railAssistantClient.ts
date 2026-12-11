/**
 * railAssistantClient.ts — 瀏覽器端：把 App 目前的查詢結果整理成助理的 context，並呼叫 /api/assistant。
 *
 * 送出去的只有這次查詢的站名、日期、班次（車次、車種、起訖時間、本站顯示的票價、即時誤點、
 * 高鐵座位）與最近搜尋的站名。不送座標、不送 session id；使用者在對話裡同意用目前位置時，
 * 只多送最近的站名與距離（context.nearby，見 assistantLocation.ts）。context 每次發問時才組，
 * 所以誤點、座位這類背景更新的資料一律是發問當下的狀態。
 */
import type { DailyTimetableOD } from './api';
import { seatTrainKey, type ThsrSeatResult } from './thsrSeats';
import { liveGatewayHeaders } from './gateTicketClient';
import {
  MAX_RECENT,
  MAX_TRAINS_PER_LEG,
  normalizeClock,
  type AssistantContext,
  type AssistantHistoryTurn,
  type AssistantReply,
  type AssistantTrain,
} from './railAssistant';

export interface AssistantContextInput {
  lang: string;
  transport: 'train' | 'hsr';
  /** 還沒查詢（或查詢的起訖站已改掉）時為 false，就不送班次 */
  hasResults: boolean;
  origin: string;
  destination: string;
  date: string;
  tripType: 'one-way' | 'round-trip';
  returnDate?: string;
  outbound: DailyTimetableOD[];
  returnTrains: DailyTimetableOD[];
  /** 本站顯示的票價（新台幣）；沒有就 undefined */
  fareOf: (train: DailyTimetableOD) => number | undefined;
  /** 即時誤點（車次 → 分鐘），只有今天的台鐵有 */
  liveDelays: Record<string, number>;
  /** 今天（台北）的 YYYY-MM-DD，用來判斷哪一程可以套即時誤點 */
  today: string;
  seats: { outbound: ThsrSeatResult | null; return: ThsrSeatResult | null };
  snapshotSavedAt?: number;
  recent: Array<{ transportType: 'train' | 'hsr'; originName: string; destName: string }>;
}

/** 「自強(3000)(EMU3000 型電車)」→「自強3000」；「區間快」不變。 */
function shortTypeName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const base = name.split(/[（(]/)[0].trim();
  return /3000/.test(name) && !base.includes('3000') ? `${base}3000` : base || undefined;
}

function toAssistantTrain(
  train: DailyTimetableOD,
  input: AssistantContextInput,
  withDelays: boolean,
  seats: ThsrSeatResult | null,
): AssistantTrain | null {
  const info = train.DailyTrainInfo;
  const no = info?.TrainNo;
  const dep = normalizeClock(train.OriginStopTime?.DepartureTime);
  const arr = normalizeClock(train.DestinationStopTime?.ArrivalTime);
  if (!no || !dep || !arr) return null;
  const out: AssistantTrain = { no, dep, arr };
  const type = shortTypeName(info?.TrainTypeName?.Zh_tw);
  if (type) out.type = type;
  if (info?.StartingStationName?.Zh_tw) out.runsFrom = info.StartingStationName.Zh_tw;
  if (info?.EndingStationName?.Zh_tw) out.runsTo = info.EndingStationName.Zh_tw;
  const fare = input.fareOf(train);
  if (fare && Number.isInteger(fare)) out.fare = fare;
  if (withDelays && no in input.liveDelays) {
    const delay = input.liveDelays[no];
    if (Number.isInteger(delay) && delay >= 0) out.delayMin = delay;
  }
  const seat = seats?.seats[seatTrainKey(no)];
  if (seat && (seat.standard || seat.business)) {
    out.seats = { ...(seat.standard && { standard: seat.standard }), ...(seat.business && { business: seat.business }) };
  }
  return out;
}

export function buildAssistantContext(input: AssistantContextInput): AssistantContext {
  const lang = input.lang.startsWith('zh') ? 'zh-TW' : 'en';
  const recent = input.recent.slice(0, MAX_RECENT).map((r) => ({
    transport: r.transportType,
    origin: r.originName,
    destination: r.destName,
  }));
  if (!input.hasResults || !input.origin || !input.destination) {
    return { lang, transport: input.transport, outbound: [], returnTrains: [], recent };
  }
  const roundTrip = input.tripType === 'round-trip';
  const convert = (trains: DailyTimetableOD[], legDate: string | undefined, seats: ThsrSeatResult | null) =>
    trains
      .map((t) => toAssistantTrain(t, input, input.transport === 'train' && legDate === input.today, seats))
      .filter((t): t is AssistantTrain => t !== null)
      .slice(0, MAX_TRAINS_PER_LEG);
  return {
    lang,
    transport: input.transport,
    search: {
      origin: input.origin,
      destination: input.destination,
      date: input.date,
      tripType: input.tripType,
      ...(roundTrip && input.returnDate && { returnDate: input.returnDate }),
    },
    outbound: convert(input.outbound, input.date, input.seats.outbound),
    returnTrains: roundTrip ? convert(input.returnTrains, input.returnDate, input.seats.return) : [],
    ...(input.snapshotSavedAt && { snapshotAt: new Date(input.snapshotSavedAt).toISOString() }),
    recent,
  };
}

/** 今天這個裝置還能問幾則（伺服器回報；沒有就是 undefined）。 */
export interface AssistantQuota {
  limit: number;
  remaining: number;
}

export type AskResult =
  | { ok: true; reply: AssistantReply; quota?: AssistantQuota }
  | { ok: false; reason: 'daily_limit'; reply: AssistantReply; quota: AssistantQuota }
  | { ok: false; reason: 'rate_limited' | 'unauthorized' | 'network' | 'server' };

function readQuota(raw: unknown): AssistantQuota | undefined {
  const q = raw as { limit?: unknown; remaining?: unknown } | null | undefined;
  if (!q || !Number.isInteger(q.limit) || !Number.isInteger(q.remaining)) return undefined;
  return { limit: q.limit as number, remaining: Math.max(0, q.remaining as number) };
}

export async function askRailAssistant(
  message: string,
  history: AssistantHistoryTurn[],
  context: AssistantContext,
  signal?: AbortSignal,
): Promise<AskResult> {
  try {
    const headers = await liveGatewayHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch('/api/assistant', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ message, history, context }),
      signal,
    });
    if (res.status === 401 || res.status === 403) return { ok: false, reason: 'unauthorized' };
    const data = (await res.json().catch(() => null)) as { reply?: AssistantReply; error?: string; quota?: unknown } | null;
    if (res.status === 429) {
      if (data?.error === 'daily_limit' && data.reply && typeof data.reply.text === 'string') {
        return { ok: false, reason: 'daily_limit', reply: data.reply, quota: readQuota(data.quota) ?? { limit: 0, remaining: 0 } };
      }
      return { ok: false, reason: 'rate_limited' };
    }
    if (!res.ok) return { ok: false, reason: 'server' };
    if (!data?.reply || typeof data.reply.text !== 'string') return { ok: false, reason: 'server' };
    return { ok: true, reply: data.reply, quota: readQuota(data.quota) };
  } catch {
    return { ok: false, reason: 'network' };
  }
}
