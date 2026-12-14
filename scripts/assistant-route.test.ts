/**
 * AI 助理自己查台鐵／高鐵時刻：從問題找起訖站與日期（assistantRouteQuestion.ts）、
 * 票價整理（railFares.ts，查詢結果也用同一套），以及 lookedUp 旗標只留給單程。
 * 純函式，不碰網路。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mentionedDate,
  operatorOf,
  parseRouteQuestion,
  questionDate,
  singleStationRole,
  stationMentions,
  type RouteStationName,
} from '../src/lib/assistantRouteQuestion.ts';
import { buildTHSRFareMap, buildTRAFareMap, fareForTrain } from '../src/lib/railFares.ts';
import { sanitizeAssistantContext } from '../src/lib/railAssistant.ts';

// 2026-12-14 是星期一
const TODAY = '2026-12-14';
const ALLOWED = Array.from({ length: 14 }, (_, i) => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + i);
  return d.toISOString().slice(0, 10);
});

const TRA: RouteStationName[] = [
  { id: '1000', zh: '臺北', en: 'Taipei' },
  { id: '1020', zh: '板橋', en: 'Banqiao' },
  { id: '1210', zh: '新竹', en: 'Hsinchu' },
  { id: '1190', zh: '北新竹', en: 'North Hsinchu' },
  { id: '3300', zh: '臺中', en: 'Taichung' },
  { id: '3360', zh: '彰化', en: 'Changhua' },
  { id: '4400', zh: '高雄', en: 'Kaohsiung' },
];
const HSR: RouteStationName[] = [
  { id: '1000', zh: '台北', en: 'Taipei' },
  { id: '1040', zh: '台中', en: 'Taichung' },
  { id: '1070', zh: '左營', en: 'Zuoying' },
];

test('台北到台中：臺／台都對得到，先講的是起站', () => {
  assert.deepEqual(parseRouteQuestion('台北到台中下一班幾點', 'train', TRA, TODAY, ALLOWED),
    { transport: 'train', originId: '1000', destId: '3300', date: TODAY });
  assert.deepEqual(parseRouteQuestion('臺中→臺北', 'train', TRA, TODAY, ALLOWED),
    { transport: 'train', originId: '3300', destId: '1000', date: TODAY });
});

test('高鐵的「高雄」是左營站', () => {
  const q = parseRouteQuestion('高鐵台北到高雄最快哪班', 'hsr', HSR, TODAY, ALLOWED);
  assert.deepEqual(q, { transport: 'hsr', originId: '1000', destId: '1070', date: TODAY });
});

test('「到 A 從 B」倒過來的說法會換回來', () => {
  const q = parseRouteQuestion('要到新竹，從板橋出發', 'train', TRA, TODAY, ALLOWED);
  assert.equal(q?.originId, '1020');
  assert.equal(q?.destId, '1210');
  const en = parseRouteQuestion('trains to Taichung from Banqiao', 'train', TRA, TODAY, ALLOWED);
  assert.equal(en?.originId, '1020');
  assert.equal(en?.destId, '3300');
});

test('三個站或只有一個站都不猜', () => {
  assert.equal(parseRouteQuestion('台北經板橋到新竹', 'train', TRA, TODAY, ALLOWED), null);
  assert.equal(parseRouteQuestion('台北下一班', 'train', TRA, TODAY, ALLOWED), null);
});

test('名字重疊取較長的：北新竹不會多算出新竹', () => {
  assert.deepEqual(stationMentions('北新竹到台北', TRA, 'train'), ['1190', '1000']);
  assert.deepEqual(stationMentions('新竹站到彰化站', TRA, 'train'), ['1210', '3360']);
});

test('英文站名要整個字對到', () => {
  assert.deepEqual(stationMentions('Taipei to North Hsinchu', TRA, 'train'), ['1000', '1190']);
});

test('日期：明天、後天、大後天、週五、下週五、12/20', () => {
  assert.equal(mentionedDate('明天台北到台中', TODAY), '2026-12-15');
  assert.equal(mentionedDate('後天', TODAY), '2026-12-16');
  assert.equal(mentionedDate('大後天', TODAY), '2026-12-17');
  assert.equal(mentionedDate('週五', TODAY), '2026-12-18');
  assert.equal(mentionedDate('星期一', TODAY), TODAY);
  assert.equal(mentionedDate('下週五', TODAY), '2026-12-25');
  assert.equal(mentionedDate('下個禮拜一', TODAY), '2026-12-21');
  assert.equal(mentionedDate('next friday', TODAY), '2026-12-25');
  assert.equal(mentionedDate('12/20', TODAY), '2026-12-20');
  assert.equal(mentionedDate('1月3日', TODAY), '2027-01-03');
  assert.equal(mentionedDate('台北到台中', TODAY), undefined);
  assert.equal(mentionedDate('13/40', TODAY), null);
});

test('超出 14 天或講了認不出的日期就不查', () => {
  assert.equal(questionDate('台北到台中', TODAY, ALLOWED), TODAY);
  assert.equal(questionDate('12/30 台北到台中', TODAY, ALLOWED), null);
  assert.equal(questionDate('13/40', TODAY, ALLOWED), null);
  assert.equal(parseRouteQuestion('12/30 台北到台中', 'train', TRA, TODAY, ALLOWED), null);
  assert.equal(parseRouteQuestion('明天台北到台中', 'train', TRA, TODAY, ALLOWED)?.date, '2026-12-15');
});

test('講了哪一種鐵路；都講或都沒講就用目前分頁', () => {
  assert.equal(operatorOf('高鐵台北到左營', 'train'), 'hsr');
  assert.equal(operatorOf('搭自強號去台中', 'hsr'), 'train');
  assert.equal(operatorOf('THSR Taipei to Zuoying', 'train'), 'hsr');
  assert.equal(operatorOf('高鐵還是台鐵比較快', 'train'), 'train');
  assert.equal(operatorOf('台北到台中', 'hsr'), 'hsr');
});

test('只講一個站的追問：「從」換起站，其他換迄站', () => {
  assert.equal(singleStationRole('那從板橋呢', '1020', TRA, 'train'), 'origin');
  assert.equal(singleStationRole('那到彰化呢', '3360', TRA, 'train'), 'destination');
  assert.equal(singleStationRole('彰化呢', '3360', TRA, 'train'), 'destination');
});

test('高鐵票價：標準、商務、自由座', () => {
  const fares = buildTHSRFareMap([{ Fares: [
    { TicketType: '標準', CabinClass: 1, FareClass: 1, Price: 700 },
    { TicketType: '商務', CabinClass: 2, FareClass: 1, Price: 1350 },
    { TicketType: '自由', CabinClass: 3, FareClass: 1, Price: 675 },
  ] }] as any);
  assert.deepEqual(fares, { standard: 700, business: 1350, unreserved: 675 });
  assert.equal(fareForTrain('hsr', {} as any, fares), 700);
  assert.deepEqual(buildTHSRFareMap([] as any), {});
  assert.equal(fareForTrain('hsr', {} as any, {}), undefined);
});

test('台鐵票價依車種，太魯閣／普悠瑪查不到時借自強的', () => {
  const fares = buildTRAFareMap([
    { TrainType: 3, Fares: [{ TicketType: '成人', CabinClass: 1, FareClass: 1, Price: 375 }] },
    { TrainType: 6, Fares: [{ TicketType: '成人', CabinClass: 1, FareClass: 1, Price: 241 }] },
  ] as any);
  assert.equal(fares['3_standard'], 375);
  assert.equal(fares['3'], 375);
  const train = (type: string) => ({ DailyTrainInfo: { TrainTypeID: type } }) as any;
  assert.equal(fareForTrain('train', train('1108'), fares), 375); // 自強
  assert.equal(fareForTrain('train', train('1101'), fares), 375); // 太魯閣借自強
  assert.equal(fareForTrain('train', train('1131'), fares), 241); // 區間
  assert.equal(fareForTrain('train', train('1110'), fares), undefined); // 莒光沒有票價就不顯示
});

test('lookedUp 只留給單程（助理自己查的路線一定是單程）', () => {
  const base = {
    lang: 'zh-TW',
    transport: 'train',
    search: { origin: '臺北', destination: '臺中', date: '2026-12-14', tripType: 'one-way', lookedUp: true },
    outbound: [{ no: '115', type: '自強', dep: '10:12', arr: '12:10', fare: 375 }],
  };
  const now = new Date('2026-12-14T02:00:00Z');
  assert.equal(sanitizeAssistantContext(base, now).search?.lookedUp, true);
  const roundTrip = { ...base, search: { ...base.search, tripType: 'round-trip', returnDate: '2026-12-15' } };
  assert.equal(sanitizeAssistantContext(roundTrip, now).search?.lookedUp, undefined);
  const truthy = { ...base, search: { ...base.search, lookedUp: 'yes' } };
  assert.equal(sanitizeAssistantContext(truthy, now).search?.lookedUp, undefined);
});
