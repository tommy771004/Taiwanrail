/**
 * railFares.ts — 把 TDX 的 ODFare 整理成「每個車種一個票價」，再依班次的車種取價。
 *
 * 查詢結果和 AI 助理自己查時刻（assistantRouteLookup.ts）共用，兩邊顯示的票價才會一樣。
 * 純函式，不碰網路、不碰 DOM。
 */
import type { DailyTimetableOD, THSRODFare, TRAODFare } from './api';

/** 車種代碼 → 票價；台鐵是 "3"、"3_standard"、"3_business"…，高鐵是 standard / business / unreserved */
export type FareMap = Record<string, number>;

export function buildTHSRFareMap(records: THSRODFare[]): FareMap {
  const list: any[] = (Array.isArray(records) ? records : [])[0]?.Fares || [];
  const pick = (cabin: number, label: string) =>
    list.find((f) => (f.CabinClass === cabin && f.FareClass === 1) || String(f.TicketType || '').includes(label))?.Price;
  const out: FareMap = {};
  const standard = pick(1, '標準');
  const business = pick(2, '商務');
  const unreserved = pick(3, '自由');
  if (standard !== undefined) out.standard = standard;
  if (business !== undefined) out.business = business;
  if (unreserved !== undefined) out.unreserved = unreserved;
  return out;
}

export function buildTRAFareMap(records: TRAODFare[]): FareMap {
  const fareMap: FareMap = {};
  (Array.isArray(records) ? records : []).forEach((f) => {
    if (f?.TrainType == null) return;
    const typeStr = f.TrainType.toString();
    const stdFare = f.Fares?.find((x) => x.CabinClass === 1 && (x.FareClass === 1 || String(x.TicketType || '').includes('成人')))?.Price
      ?? f.Fares?.find((x) => x.CabinClass === 1)?.Price
      ?? f.Fares?.[0]?.Price ?? f.Fares?.[0]?.Fare;
    const bizFare = f.Fares?.find((x) => x.CabinClass === 2 && (x.FareClass === 1 || String(x.TicketType || '').includes('成人')))?.Price
      ?? f.Fares?.find((x) => x.CabinClass === 2)?.Price;
    if (stdFare !== undefined) {
      fareMap[`${typeStr}_standard`] = stdFare;
      fareMap[typeStr] = stdFare; // getPrice 舊的鍵
    }
    if (bizFare !== undefined) fareMap[`${typeStr}_business`] = bizFare;
  });
  return fareMap;
}

/** 台鐵車種代碼（TrainTypeID）→ ODFare 的 TrainType */
function traFareType(typeId: string): string {
  if (typeId === '1101') return '1'; // 太魯閣
  if (typeId === '1102') return '2'; // 普悠瑪
  if (['1100', '1103', '1104', '1105', '1106', '1107', '1108'].includes(typeId)) return '3'; // 自強
  if (['1110', '1111', '1114', '1115'].includes(typeId)) return '4'; // 莒光
  if (typeId === '1120') return '5'; // 復興
  return '6'; // 區間
}

/** 這班車在本站顯示的票價（新台幣）；沒有就 undefined */
export function fareForTrain(transport: 'train' | 'hsr', train: DailyTimetableOD, fares: FareMap): number | undefined {
  if (transport === 'hsr') return fares.standard || undefined;
  const type = traFareType(train.DailyTrainInfo?.TrainTypeID || '');
  // 太魯閣、普悠瑪、自強常常同價，查不到時借自強的
  return fares[`${type}_standard`] || fares[type] || (['1', '2', '3'].includes(type) ? fares['3'] : undefined) || undefined;
}
