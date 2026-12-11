/**
 * AI 乘車助理在「單車」分頁（src/lib/bikeAssistant.ts 與 railAssistant.ts 的 bike 分支），
 * 以及跨分頁（context.others、assistantViews.ts）的邊界：
 * - 單車只用畫面上的站點回答；車數、公尺、公里、步行分鐘都要對得到資料，金額一律擋。
 * - 其他分頁稍早的畫面帶進來時標著讀取時間；即時讀數過舊就清掉（捷運看板 2 分、公車 5 分、
 *   單車與台鐵誤點／高鐵座位 10 分），超過 12 小時整份不帶。
 * - 問別的分頁：有那份資料就用那份回答並說是幾點查到的；沒有就交給模型說明。
 * - 10 次額度是每台裝置每天一份，跟分頁無關（assistantQuota.ts，這裡不重測）。
 * 模型一律用假的 callModel。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  answerLocally,
  assistantCopy,
  buildSystemPrompt,
  findUngroundedFacts,
  interpretModelReply,
  mentionedTab,
  sanitizeAssistantContext,
  type AssistantContext,
} from '../src/lib/railAssistant.ts';
import {
  answerBikeLocally,
  bikeHasData,
  detectBikeIntent,
  sanitizeBikeData,
  type BikeAssistantData,
} from '../src/lib/bikeAssistant.ts';
import type { MetroAssistantData } from '../src/lib/metroAssistant.ts';
import type { BusAssistantData } from '../src/lib/busAssistant.ts';
import { clearAssistantViews, recallAssistantViews, rememberAssistantView, withOtherViews } from '../src/lib/assistantViews.ts';
import { resetAssistantRateLimitForTests, runRailAssistantHttp } from '../src/lib/railAssistantHttp.ts';
import { GATE_COOKIE_NAME, mintClaims, signGateTicket } from '../src/lib/gateTicketCrypto.ts';

// 台北 10:00
const NOW = new Date('2026-12-11T02:00:00Z');
const SECRET = 'test-gate-secret-for-bike-assistant-0123456789';
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000).toISOString();

function nearby(): BikeAssistantData {
  return {
    view: 'nearby',
    mode: 'rent',
    place: '信義區',
    asOf: '09:59',
    state: 'ok',
    source: 'official',
    docks: [
      { name: '捷運市政府站(3號出口)', area: '臺北市信義區', distanceM: 120, bikes: 0, ebikes: 0, docks: 30 },
      { name: '臺北市政府', area: '臺北市信義區', distanceM: 260, bikes: 12, ebikes: 3, docks: 4, selected: true },
      { name: '松壽廣場', area: '臺北市信義區', distanceM: 480, bikes: 5, ebikes: 0, docks: 0 },
      { name: '信義廣場(台北101)', area: '臺北市信義區', distanceM: 1500, suspended: true },
    ],
    favs: [{ name: '台大總圖', area: '臺北市大安區', bikes: 7, docks: 9 }],
  };
}

function bikeCtx(data: BikeAssistantData = nearby(), lang: 'zh-TW' | 'en' = 'zh-TW'): AssistantContext {
  return sanitizeAssistantContext({ lang, transport: 'bike', bike: data }, NOW);
}

function metroBoard(): MetroAssistantData {
  return {
    system: '台北捷運',
    mode: 'board',
    alerts: [],
    board: {
      station: '台北車站',
      lines: [{
        line: '淡水信義線',
        directions: [{ heading: '往 淡水', platform: '1', trains: [{ minutes: 2, live: true }, { minutes: 8, live: false, time: '10:08' }], first: '06:00', last: '24:00' }],
      }],
    },
  };
}

function busStop(): BusAssistantData {
  return {
    view: 'stop',
    asOf: '09:58',
    etaState: 'ok',
    stop: { name: '捷運中山站', sides: [{ heading: '往北', rows: [{ route: '307', toward: '撫遠街', eta: { kind: 'minutes', min: 7 } }] }] },
  };
}

const railRaw = {
  transport: 'train',
  search: { origin: '臺北', destination: '臺中', date: '2026-12-11', tripType: 'one-way' },
  outbound: [
    { no: '111', type: '自強', dep: '10:30', arr: '12:28', fare: 375, delayMin: 5 },
    { no: '115', type: '自強', dep: '11:00', arr: '12:58', fare: 375 },
  ],
  returnTrains: [],
  recent: [],
};

/* ─────────────────────────── 單車分頁 ─────────────────────────── */

test('sanitizeBikeData: drops bad docks and counts, keeps none when expired', () => {
  const clean = sanitizeBikeData({
    view: 'nearby', mode: 'return', asOf: '9:59', state: 'ok',
    docks: [
      { name: '<b>A站</b>', bikes: -1, docks: 3.5, distanceM: 10 },
      { name: '', bikes: 3 },
      { name: 'B站', bikes: 2, ebikes: 5, docks: 1 },
    ],
    favs: 'x',
  })!;
  assert.equal(clean.mode, 'return');
  assert.equal(clean.asOf, '09:59');
  assert.deepEqual(clean.docks, [{ name: 'b A站 /b', distanceM: 10 }, { name: 'B站', bikes: 2, docks: 1 }]);
  assert.deepEqual(clean.favs, []);
  const expired = sanitizeBikeData({ ...nearby(), state: 'expired' })!;
  assert.ok(expired.docks.every((d) => d.bikes === undefined && d.docks === undefined));
  assert.equal(sanitizeBikeData({ view: 'map' }), undefined);
  assert.equal(bikeHasData(sanitizeBikeData({ view: 'nearby', docks: [] })), false);
});

test('detectBikeIntent', () => {
  assert.equal(detectBikeIntent('最近哪裡借得到車？'), 'rent');
  assert.equal(detectBikeIntent('哪裡可以還車？'), 'return');
  assert.equal(detectBikeIntent('附近有電輔車嗎？'), 'ebike');
  assert.equal(detectBikeIntent('臺北市政府還有幾台'), 'count');
  assert.equal(detectBikeIntent('YouBike 怎麼收費？'), 'fare');
  assert.equal(detectBikeIntent('附近哪裡可以還車'), 'return');
  assert.equal(detectBikeIntent('附近有車嗎'), 'rent');
  assert.equal(detectBikeIntent('今天天氣如何'), null);
});

test('answerBikeLocally: picks the nearest open docks from the screen, never invents', () => {
  const data = nearby();
  assert.equal(
    answerBikeLocally('最近哪裡借得到車？', data, 'zh-TW'),
    '借得到車的站點：臺北市政府：可借 12 台（其中電輔車 3 台）、可還 4 位（260 公尺，步行約 3 分）；松壽廣場：可借 5 台、可還 0 位（480 公尺，步行約 6 分）。（09:59 更新）',
  );
  assert.match(answerBikeLocally('哪裡可以還車？', data, 'zh-TW')!, /^可以還車的站點：捷運市政府站\(3號出口\)：可借 0 台、可還 30 位/);
  assert.match(answerBikeLocally('附近有電輔車嗎？', data, 'zh-TW')!, /^有電輔車的站點：臺北市政府/);
  assert.match(answerBikeLocally('台大總圖還有幾台', data, 'zh-TW')!, /^台大總圖：可借 7 台、可還 9 位/);
  // 「還有幾台」沒講站名：用點開的那一站
  assert.match(answerBikeLocally('還有幾台', data, 'zh-TW')!, /^臺北市政府：/);
  // 費率沒有資料：不給數字
  assert.doesNotMatch(answerBikeLocally('YouBike 怎麼收費？', data, 'zh-TW')!, /\d/);
  // 讀數過舊：不給數字
  assert.equal(answerBikeLocally('最近哪裡借得到車？', { ...data, state: 'expired' }, 'zh-TW'), '這一頁的車數讀數已經太舊或還沒讀到，我沒有數字可以參考。可以按重新整理，或過一下再問。');
  assert.match(answerBikeLocally('最近哪裡借得到車？', undefined, 'zh-TW')!, /還沒有站點/);
  assert.match(answerBikeLocally('Where can I rent a bike nearby?', data, 'en')!, /^Docks with bikes to rent: 臺北市政府: 12 bikes \(3 e-bikes\)/);
});

test('guard: bike counts, distances and walking minutes must be on screen; any price is blocked', () => {
  const c = bikeCtx();
  assert.deepEqual(findUngroundedFacts('臺北市政府還有 12 台，走路約 3 分鐘，260 公尺。', c, NOW), []);
  assert.deepEqual(findUngroundedFacts('一般車 9 台。', c, NOW), []);
  assert.deepEqual(findUngroundedFacts('臺北市政府大約 0.3 公里。', c, NOW), []);
  assert.deepEqual(findUngroundedFacts('臺北市政府還有 15 台。', c, NOW), ['15 台']);
  assert.deepEqual(findUngroundedFacts('松壽廣場在 900 公尺外。', c, NOW), ['900 公尺']);
  assert.deepEqual(findUngroundedFacts('步行約 25 分鐘。', c, NOW), ['25 分鐘']);
  assert.equal(findUngroundedFacts('前 30 分鐘 10 元。', c, NOW).length > 0, true);
  const bad = interpretModelReply('{"scope":"rail","text":"臺北市政府有 40 台車。","trains":[]}', c, NOW);
  assert.equal(bad.source, 'guard');
  assert.equal(bad.text, assistantCopy('zh-TW', 'bike').guard);
  assert.equal(interpretModelReply('{"scope":"outside"}', c, NOW).text, assistantCopy('zh-TW', 'bike').outside);
});

test('system prompt: bike data block and the cross-tab section', () => {
  const prompt = buildSystemPrompt(bikeCtx(), NOW);
  assert.match(prompt, /臺北市政府 \| 臺北市信義區 \| 260 m \(3 min walk\) \| bikes 12 \(e-bikes 3\) \| empty docks 4 \| \[the dock the user opened\]/);
  assert.match(prompt, /Counts as of 09:59/);
  assert.match(prompt, /Other tabs \(earlier views/);
  assert.match(prompt, /\(none: the user has not looked anything up on another tab/);
  assert.ok(prompt.indexOf('Other tabs') < prompt.indexOf('Grounding rules'));
});

/* ─────────────────────────── 跨分頁 ─────────────────────────── */

test('mentionedTab: one tab named, 單車接駁 is a planner category', () => {
  assert.equal(mentionedTab('剛剛那站捷運還要多久'), 'metro');
  assert.equal(mentionedTab('附近 YouBike 還有車嗎'), 'bike');
  assert.equal(mentionedTab('307 公車幾分到'), 'bus');
  assert.equal(mentionedTab('單車接駁要多久'), null);
  assert.equal(mentionedTab('坐完台鐵再轉捷運'), null);
  assert.equal(mentionedTab('下一班什麼時候'), null);
});

test('others: sanitized, aged, one per tab, newest kept, never nested', () => {
  const ctx = sanitizeAssistantContext({
    lang: 'zh-TW',
    transport: 'bike',
    bike: nearby(),
    others: [
      { at: minutesAgo(1), context: { lang: 'en', transport: 'metro', metro: metroBoard(), others: [{ at: minutesAgo(1), context: railRaw }] } },
      { at: minutesAgo(3), context: { transport: 'metro', metro: metroBoard() } },
      { at: minutesAgo(8), context: { transport: 'bus', bus: busStop() } },
      { at: minutesAgo(30), context: railRaw },
      { at: minutesAgo(20), context: { transport: 'bike', bike: nearby() } },
      { at: minutesAgo(13 * 60), context: { transport: 'hsr', search: railRaw.search, outbound: railRaw.outbound } },
      { at: 'yesterday', context: railRaw },
      { at: minutesAgo(2), context: { transport: 'plan' } },
    ],
  }, NOW);
  const others = ctx.others!;
  assert.deepEqual(others.map((o) => [o.context.transport, o.ageMin]), [['metro', 1], ['bus', 8], ['train', 30]]);
  // 語言跟著目前的對話；不再往下帶 others
  assert.equal(others[0].context.lang, 'zh-TW');
  assert.equal(others[0].context.others, undefined);
  // 捷運看板 1 分鐘前：倒數還留著
  assert.equal(others[0].context.metro!.board!.lines[0].directions[0].trains.length, 2);
  // 公車 8 分鐘前：到站時間清掉
  assert.equal(others[1].context.bus!.etaState, 'expired');
  assert.deepEqual(others[1].context.bus!.stop!.sides[0].rows[0].eta, { kind: 'none' });
  // 台鐵 30 分鐘前：誤點清掉，班次留著
  assert.equal(others[2].context.outbound.length, 2);
  assert.equal(others[2].context.outbound[0].delayMin, undefined);
});

test('others: an old metro board loses its countdown, old bike counts are cleared', () => {
  const ctx = sanitizeAssistantContext({
    transport: 'train',
    ...railRaw,
    others: [
      { at: minutesAgo(5), context: { transport: 'metro', metro: metroBoard() } },
      { at: minutesAgo(15), context: { transport: 'bike', bike: nearby() } },
    ],
  }, NOW);
  const [metro, bike] = ctx.others!;
  assert.deepEqual(metro.context.metro!.board!.lines[0].directions[0].trains, []);
  assert.equal(metro.context.metro!.board!.lines[0].directions[0].first, '06:00');
  assert.equal(bike.context.bike!.state, 'expired');
  assert.ok(bike.context.bike!.docks.every((d) => d.bikes === undefined));
  const prompt = buildSystemPrompt(ctx, NOW);
  assert.match(prompt, /\[metro tab, read at 09:55, 5 min ago; the board's minutes-to-arrival were cleared/);
  assert.match(prompt, /\[bike tab, read at 09:45, 15 min ago; dock counts were cleared/);
});

test('answerLocally: a question about another tab uses that tab, says when it was read, no train cards', () => {
  const ctx = sanitizeAssistantContext({
    ...railRaw,
    lang: 'zh-TW',
    others: [{ at: minutesAgo(4), context: { transport: 'bike', bike: nearby() } }],
  }, NOW);
  const reply = answerLocally('附近哪裡借得到 YouBike？', ctx, NOW)!;
  assert.equal(reply.source, 'local');
  assert.deepEqual(reply.trains, []);
  assert.match(reply.text, /^（你 09:56 在單車分頁查到的）借得到車的站點：臺北市政府/);
  // 沒有那個分頁的資料：交給模型（不在這裡猜）
  assert.equal(answerLocally('307 公車還要多久', ctx, NOW), null);
  // 規劃分頁的路線本來就有單車接駁，不轉
  const plan = sanitizeAssistantContext({ lang: 'zh-TW', transport: 'plan', others: [{ at: minutesAgo(4), context: { transport: 'bike', bike: nearby() } }] }, NOW);
  // （沒有規劃結果時，這句會被當成「離我最近的 YouBike」，請使用者分享位置；見 assistant-location.test.ts）
  assert.ok(!answerLocally('附近哪裡借得到 YouBike？', plan, NOW)?.text.startsWith('（你'));
});

test('guard: facts from other tabs count, but only from those tabs', () => {
  const ctx = sanitizeAssistantContext({
    ...railRaw,
    lang: 'zh-TW',
    others: [
      { at: minutesAgo(1), context: { transport: 'metro', metro: metroBoard() } },
      { at: minutesAgo(4), context: { transport: 'bike', bike: nearby() } },
    ],
  }, NOW);
  // 捷運的時間、單車的車數都有依據
  assert.deepEqual(findUngroundedFacts('捷運 10:08 有一班往淡水；臺北市政府還有 12 台。', ctx, NOW, '捷運跟 YouBike 呢'), []);
  assert.deepEqual(findUngroundedFacts('臺北市政府還有 25 台。', ctx, NOW, 'YouBike 呢'), ['25 台']);
  assert.deepEqual(findUngroundedFacts('捷運 10:12 有一班。', ctx, NOW, '捷運呢'), ['10:12']);
  // 在台鐵分頁問捷運：「N 分」也要查；台鐵自己的車程（118 分）可以用
  assert.equal(findUngroundedFacts('捷運還要 2 分鐘到。', ctx, NOW, '捷運還要多久').length, 0);
  assert.equal(findUngroundedFacts('捷運還要 15 分鐘到。', ctx, NOW, '捷運還要多久').length, 1);
  // 只問台鐵：「還有 25 分鐘開」照舊不檢查
  assert.deepEqual(findUngroundedFacts('111 次還有 30 分鐘開。', ctx, NOW, '下一班'), []);
});

/* ─────────────────────────── 瀏覽器端暫存 ─────────────────────────── */

function fakeSessionStorage() {
  const m = new Map<string, string>();
  (globalThis as any).sessionStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
  };
  return m;
}

test('assistantViews: one view per tab in sessionStorage, empty screens are not saved, old ones dropped', () => {
  const store = fakeSessionStorage();
  clearAssistantViews();
  const bike = bikeCtx();
  const rail = sanitizeAssistantContext({ ...railRaw, lang: 'zh-TW', recent: [{ origin: 'A', destination: 'B' }] }, NOW);
  rememberAssistantView(rail, new Date(NOW.getTime() - 60_000));
  rememberAssistantView(sanitizeAssistantContext({ transport: 'metro' }, NOW), NOW); // 沒資料：不記
  rememberAssistantView(sanitizeAssistantContext({ transport: 'bus', bus: busStop() }, NOW), new Date(NOW.getTime() - 13 * 3_600_000));
  assert.deepEqual(Object.keys(JSON.parse(store.get('_rl_ai_views_v1')!)), ['train', 'bus']);
  const views = recallAssistantViews('bike', NOW);
  assert.deepEqual(views.map((v) => v.context.transport), ['train']); // 公車太舊
  assert.deepEqual(views[0].context.recent, []);
  const asked = withOtherViews(bike, NOW);
  assert.equal(asked.others!.length, 1);
  assert.equal(asked.others![0].context.transport, 'train');
  // 問完之後單車分頁也記下來了，台鐵分頁問就看得到
  assert.deepEqual(recallAssistantViews('train', NOW).map((v) => v.context.transport), ['bike']);
  delete (globalThis as any).sessionStorage;
});

/* ─────────────────────────── HTTP ─────────────────────────── */

test('http: bike context and other tabs go through the same gate; local answer without a model', async () => {
  resetAssistantRateLimitForTests();
  const claims = mintClaims(NOW.getTime());
  const base = {
    method: 'POST',
    origin: 'https://taiwanrail.vercel.app',
    requestHost: 'taiwanrail.vercel.app',
    authorization: '',
    cookieHeader: `${GATE_COOKIE_NAME}=${claims.jti}`,
    ticketHeader: signGateTicket(claims, SECRET),
    clientKey: 'k-bike',
  };
  let called = false;
  const res = await runRailAssistantHttp(
    { ...base, body: { message: '台大總圖還有幾台', context: { lang: 'zh-TW', transport: 'bike', bike: nearby() } } },
    { gateSecret: SECRET, now: NOW, callModel: async () => { called = true; return '{}'; } },
  );
  assert.equal(res.status, 200);
  assert.equal(called, false);
  assert.equal((res.body as any).reply.text, '台大總圖：可借 7 台、可還 9 位。（09:59 更新）');

  let prompt = '';
  const viaModel = await runRailAssistantHttp(
    { ...base, body: { message: '剛剛那班台鐵幾點到？', context: { lang: 'zh-TW', transport: 'bike', bike: nearby(), others: [{ at: minutesAgo(30), context: railRaw }] } } },
    {
      gateSecret: SECRET,
      now: NOW,
      callModel: async (messages) => {
        prompt = messages[0].content as string;
        return '{"scope":"rail","text":"你 09:30 在台鐵分頁查的 111 次，表定 12:28 到臺中。","trains":[]}';
      },
    },
  );
  assert.equal(viaModel.status, 200);
  assert.match(prompt, /\[TRA tab, read at 09:30, 30 min ago; live delays and seat status were cleared/);
  assert.equal((viaModel.body as any).reply.text, '你 09:30 在台鐵分頁查的 111 次，表定 12:28 到臺中。');
});
