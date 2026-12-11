/**
 * AI 乘車助理的「離我最近的站」「我在哪」與天氣（src/lib/assistantLocation.ts、assistantNearby.ts，
 * railAssistant.ts 的 nearby 分支）：
 * - 問位置才要位置；問天氣、問班次、問某個站附近的餐廳都不要。
 * - 位置要使用者在對話裡按了才取（瀏覽器端，這裡測定位結果的處理）；拒絕、不能定位、逾時都有固定的話。
 * - 最近的站用網站的靜態站點資料在瀏覽器裡算；送給伺服器、模型的只有站名與距離，沒有座標。
 * - 座標不寫進 geo.ts 的記憶體（查詢紀錄會帶）、不寫 localStorage、不跟著其他分頁的紀錄存。
 * - 離所有站都太遠、資料讀不到、定位誤差大，各有說法；模型回覆的距離、分鐘要對得上資料。
 * 模型一律用假的 callModel。
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  NEARBY_MAX_M,
  answerNearbyLocally,
  detectLocationIntent,
  locateFailureReply,
  nearbyDataBlock,
  nearestPoint,
  sanitizeNearby,
  tabAlreadyNearby,
  weatherReply,
  type NearbyData,
} from '../src/lib/assistantLocation.ts';
import {
  answerLocally,
  buildSystemPrompt,
  findUngroundedFacts,
  nearbyAnsweredByTabs,
  sanitizeAssistantContext,
} from '../src/lib/railAssistant.ts';
import { rememberAssistantView, recallAssistantViews } from '../src/lib/assistantViews.ts';
import { resetAssistantRateLimitForTests, runRailAssistantHttp } from '../src/lib/railAssistantHttp.ts';
import { GATE_COOKIE_NAME, mintClaims, signGateTicket } from '../src/lib/gateTicketCrypto.ts';

// 台北 10:00
const NOW = new Date('2026-12-11T02:00:00Z');
const SECRET = 'test-gate-secret-for-location-assistant-0123456789';
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000).toISOString();

function nearby(over: Partial<NearbyData> = {}): NearbyData {
  return {
    at: minutesAgo(1),
    accuracyM: 30,
    searched: ['train', 'hsr', 'metro'],
    failed: [],
    places: [
      { kind: 'train', name: '臺北', distanceM: 420 },
      { kind: 'hsr', name: '台北', distanceM: 460 },
      { kind: 'metro', name: '台北車站', line: '板南線、淡水信義線', distanceM: 300 },
    ],
    ...over,
  };
}

/* ─────────────────────────── 認問題 ─────────────────────────── */

test('location intent: nearest station, by kind and by tab', () => {
  assert.deepEqual(detectLocationIntent('離我最近的高鐵站在哪'), { type: 'nearest', kinds: ['hsr'] });
  assert.deepEqual(detectLocationIntent('最近的捷運站'), { type: 'nearest', kinds: ['metro'] });
  assert.deepEqual(detectLocationIntent('附近有公車站嗎'), { type: 'nearest', kinds: ['bus'] });
  assert.deepEqual(detectLocationIntent('離我最近的 YouBike'), { type: 'nearest', kinds: ['bike'] });
  assert.deepEqual(detectLocationIntent('Where is the nearest MRT station?'), { type: 'nearest', kinds: ['metro'] });
  assert.deepEqual(detectLocationIntent('離我最近的高鐵和捷運站'), { type: 'nearest', kinds: ['hsr', 'metro'] });
  // 沒說哪一種：用這個分頁的那一種；規劃分頁三種都找
  assert.deepEqual(detectLocationIntent('離我最近的站', 'hsr'), { type: 'nearest', kinds: ['hsr'] });
  assert.deepEqual(detectLocationIntent('離我最近的站', 'bike'), { type: 'nearest', kinds: ['bike'] });
  assert.deepEqual(detectLocationIntent('離我最近的站', 'plan'), { type: 'nearest', kinds: ['train', 'hsr', 'metro'] });
  // 下雨了還是在找站
  assert.deepEqual(detectLocationIntent('下雨了，離我最近的捷運站在哪'), { type: 'nearest', kinds: ['metro'] });
});

test('location intent: where am I, and weather never asks for a location', () => {
  assert.deepEqual(detectLocationIntent('我現在在哪'), { type: 'whereAmI', kinds: ['train', 'hsr', 'metro'] });
  assert.deepEqual(detectLocationIntent('我目前的位置在哪裡'), { type: 'whereAmI', kinds: ['train', 'hsr', 'metro'] });
  assert.deepEqual(detectLocationIntent('Where am I?'), { type: 'whereAmI', kinds: ['train', 'hsr', 'metro'] });
  assert.deepEqual(detectLocationIntent('今天天氣如何'), { type: 'weather' });
  assert.deepEqual(detectLocationIntent('我這裡會下雨嗎'), { type: 'weather' });
  assert.deepEqual(detectLocationIntent('我現在位置的天氣'), { type: 'weather' });
  assert.deepEqual(detectLocationIntent("What's the weather like?"), { type: 'weather' });
});

test('location intent: timetable, named places, food and riding-in-weather questions are not location questions', () => {
  for (const q of [
    '最近一班高鐵幾點',
    '最近的高鐵站幾點有車',
    '最近的車',
    '下一班幾點',
    '台北車站附近有什麼好吃的',
    '台北車站附近有 YouBike 嗎',
    '離我最近的餐廳',
    '颱風天高鐵會停駛嗎',
    '下雨天捷運會誤點嗎',
    '',
  ]) {
    assert.equal(detectLocationIntent(q), null, q);
  }
});

test('the bike and bus tabs answer "nearby" themselves when they already show nearby docks or stops', () => {
  const intent = detectLocationIntent('附近的 YouBike 站', 'bike')!;
  assert.equal(tabAlreadyNearby(intent, 'bike', true), true);
  assert.equal(tabAlreadyNearby(intent, 'bike', false), false);
  assert.equal(tabAlreadyNearby(detectLocationIntent('離我最近的捷運站', 'bike')!, 'bike', true), false);
  assert.equal(tabAlreadyNearby({ type: 'weather' }, 'bike', true), false);

  // 單車分頁有附近站點：照舊用分頁自己的資料回答，不要位置
  const ctx = sanitizeAssistantContext({
    lang: 'zh-TW',
    transport: 'bike',
    bike: { view: 'nearby', mode: 'rent', asOf: '09:59', state: 'ok', docks: [{ name: '臺北市政府', distanceM: 260, bikes: 12, docks: 4 }], favs: [] },
  }, NOW);
  const reply = answerLocally('附近的 YouBike 站', ctx, NOW);
  assert.ok(reply && !/位置/.test(reply.text), reply?.text);
  assert.equal(nearbyAnsweredByTabs(detectLocationIntent('附近的 YouBike 站', 'bike'), ctx), true);
  // 在台鐵分頁問，而單車分頁稍早列著附近站點：也用那份（會說是幾點在單車分頁查到的）
  const rail = sanitizeAssistantContext({ lang: 'zh-TW', transport: 'train', others: [{ at: minutesAgo(3), context: { transport: 'bike', bike: ctx.bike } }] }, NOW);
  assert.equal(nearbyAnsweredByTabs(detectLocationIntent('附近哪裡借得到 YouBike？', 'train'), rail), true);
  assert.match(answerLocally('附近哪裡借得到 YouBike？', rail, NOW)!.text, /^（你 09:57 在單車分頁查到的）/);
  // 問的是捷運站：單車的附近站點幫不上，要位置
  assert.equal(nearbyAnsweredByTabs(detectLocationIntent('離我最近的捷運站', 'train'), rail), false);
});

/* ─────────────────────────── 算最近 ─────────────────────────── */

test('nearestPoint: closest point within range, rounded; points without coordinates are skipped', () => {
  const points = [
    { name: '遠', lat: 25.1, lon: 121.6 },
    { name: '壞', lat: Number.NaN, lon: 121.5 },
    { name: '近', line: '板南線', lat: 25.0478, lon: 121.517 },
  ];
  const p = nearestPoint(25.0463, 121.5174, points, 'metro')!;
  assert.equal(p.name, '近');
  assert.equal(p.line, '板南線');
  assert.equal(p.distanceM % 10, 0);
  assert.ok(p.distanceM > 100 && p.distanceM < 250, String(p.distanceM));
  // 範圍外（東京）沒有
  assert.equal(nearestPoint(35.68, 139.76, points, 'metro'), null);
  assert.equal(nearestPoint(25.0463, 121.5174, [], 'train'), null);
});

/* ─────────────────────────── 清理 ─────────────────────────── */

test('sanitizeNearby keeps names and rounded distances only; coordinates, stale and unknown fields are dropped', () => {
  const raw = {
    at: minutesAgo(2),
    accuracyM: 33.4,
    lat: 25.0463,
    lon: 121.5174,
    searched: ['metro', 'bike', 'plane', 'metro'],
    failed: ['bike', 'train'],
    places: [
      { kind: 'metro', name: '台北車站<script>', line: '板南線', distanceM: 304, lat: 25.04, lon: 121.51 },
      { kind: 'metro', name: '重複', distanceM: 10 },
      { kind: 'train', name: '沒找過的種類', distanceM: 100 },
      { kind: 'bike', name: '太遠', distanceM: 9_000 },
      { kind: 'plane', name: '機場', distanceM: 1 },
    ],
  };
  const n = sanitizeNearby(raw, NOW)!;
  assert.deepEqual(n.searched, ['metro', 'bike']);
  assert.deepEqual(n.failed, ['bike']);
  assert.equal(n.accuracyM, 30);
  assert.deepEqual(n.places, [{ kind: 'metro', name: '台北車站 script', line: '板南線', distanceM: 300 }]);
  assert.doesNotMatch(JSON.stringify(n), /25\.04|121\.5|"lat"|"lon"/);

  assert.equal(sanitizeNearby({ ...raw, at: minutesAgo(11) }, NOW), undefined, 'older than 10 minutes');
  assert.equal(sanitizeNearby({ ...raw, at: minutesAgo(-5) }, NOW), undefined, 'in the future');
  assert.equal(sanitizeNearby({ ...raw, accuracyM: -1 }, NOW), undefined);
  assert.equal(sanitizeNearby('nope', NOW), undefined);
  // YouBike 以外沒有車數
  const counts = sanitizeNearby({ at: minutesAgo(1), accuracyM: 20, searched: ['metro', 'bike'], failed: [], places: [
    { kind: 'metro', name: 'A', distanceM: 100, bikes: 3 },
    { kind: 'bike', name: 'B', distanceM: 100, bikes: 3, docks: 7 },
  ] }, NOW)!;
  assert.deepEqual(counts.places, [{ kind: 'metro', name: 'A', distanceM: 100 }, { kind: 'bike', name: 'B', distanceM: 100, bikes: 3, docks: 7 }]);
});

test('nearby only rides on the question itself: not inside other tabs, not in the stored views', () => {
  const ctx = sanitizeAssistantContext({
    lang: 'zh-TW',
    transport: 'train',
    nearby: nearby(),
    others: [{ at: minutesAgo(5), context: { transport: 'metro', nearby: nearby() } }],
  }, NOW);
  assert.ok(ctx.nearby);
  assert.equal(ctx.others?.length ?? 0, 0, 'a metro view without data is dropped, and nested nearby never survives');

  const store = new Map<string, string>();
  (globalThis as any).sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const rail = sanitizeAssistantContext({
    lang: 'zh-TW', transport: 'train',
    search: { origin: '臺北', destination: '臺中', date: '2026-12-11', tripType: 'one-way' },
    outbound: [{ no: '111', type: '自強', dep: '11:00', arr: '12:28' }],
  }, NOW);
  rememberAssistantView({ ...rail, nearby: nearby() }, NOW);
  assert.doesNotMatch(store.get('_rl_ai_views_v1')!, /nearby|台北車站/);
  assert.equal(recallAssistantViews('bike', NOW)[0].context.nearby, undefined);
  delete (globalThis as any).sessionStorage;
});

/* ─────────────────────────── 回答 ─────────────────────────── */

const ctxWith = (n?: NearbyData, transport = 'train', lang: 'zh-TW' | 'en' = 'zh-TW') =>
  sanitizeAssistantContext({ lang, transport, ...(n && { nearby: n }) }, NOW);

test('answers the nearest station from the browser-computed result, with line, distance and walk', () => {
  const reply = answerLocally('離我最近的捷運站在哪', ctxWith(nearby()), NOW)!;
  assert.equal(reply.source, 'local');
  assert.equal(reply.scope, 'rail');
  assert.equal(
    reply.text,
    '依你 09:59 的位置：最近的捷運／輕軌站是「台北車站」（板南線、淡水信義線），直線約 300 公尺，走路約 4 分鐘。距離是直線距離，實際走路會再遠一些。',
  );
  // 在捷運分頁問「最近的捷運站」也是找站，不是看板
  assert.match(answerLocally('最近的捷運站', ctxWith(nearby(), 'metro'), NOW)!.text, /台北車站/);
  // 在台鐵分頁問「離我最近的站」：台鐵站
  assert.match(answerLocally('離我最近的站', ctxWith(nearby()), NOW)!.text, /最近的台鐵車站是「臺北」，直線約 420 公尺，走路約 6 分鐘/);
  // 高鐵 14 公里：用公里，不說走路
  const far = nearby({ places: [{ kind: 'hsr', name: '板橋', distanceM: 14_360 }] });
  assert.match(answerLocally('離我最近的高鐵站', ctxWith(far), NOW)!.text, /直線約 14\.4 公里。/);
});

test('red light: far from every station, data unreadable, poor accuracy, no location shared', () => {
  const far = nearby({ places: [] });
  const text = answerLocally('離我最近的捷運站', ctxWith(far), NOW)!.text;
  assert.equal(text, '依你 09:59 的位置：你附近 10 公里內沒有捷運／輕軌站。');

  const failed = nearby({ failed: ['metro'], places: [] });
  assert.match(answerLocally('離我最近的捷運站', ctxWith(failed), NOW)!.text, /捷運／輕軌站的資料暫時讀不到。$/);

  const fuzzy = nearby({ accuracyM: 1_200 });
  assert.match(answerLocally('離我最近的捷運站', ctxWith(fuzzy), NOW)!.text, /^依你 09:59 的位置（定位誤差約 1\.2 公里，結果可能不準）：/);

  // 沒有位置資料（或已經過期被清掉）：請使用者分享位置，不猜
  const none = answerLocally('離我最近的捷運站', ctxWith(undefined), NOW)!;
  assert.match(none.text, /需要你的位置/);
  const stale = sanitizeAssistantContext({ lang: 'zh-TW', transport: 'train', nearby: nearby({ at: minutesAgo(15) }) }, NOW);
  assert.equal(stale.nearby, undefined);
  assert.match(answerLocally('離我最近的捷運站', stale, NOW)!.text, /需要你的位置/);
});

test('where am I: nearest stations only, never an address', () => {
  const text = answerLocally('我現在在哪', ctxWith(nearby()), NOW)!.text;
  assert.match(text, /^我不查地址，只用最近的站告訴你大概在哪。依你 09:59 的位置：/);
  assert.match(text, /臺北/);
  assert.match(text, /台北車站/);
  assert.doesNotMatch(text, /號|街|[^走]路|區/);
});

test('weather is outside, on every tab, with no location and no model', () => {
  for (const tab of ['train', 'hsr', 'metro', 'plan', 'bus', 'bike']) {
    const reply = answerLocally('今天天氣如何', ctxWith(undefined, tab), NOW)!;
    assert.equal(reply.scope, 'outside', tab);
    assert.equal(reply.text, weatherReply('zh-TW'));
  }
  assert.equal(answerLocally("What's the weather like?", ctxWith(undefined, 'train', 'en'), NOW)!.text, weatherReply('en'));
});

test('English answer', () => {
  const text = answerNearbyLocally('Where is the nearest MRT station?', nearby(), 'en')!;
  assert.equal(
    text,
    'Based on your location at 09:59: The nearest metro or light-rail station is 台北車站 (板南線、淡水信義線), about 300 m in a straight line, about a 4-minute walk. Distances are straight-line; the walk is usually a bit longer.',
  );
});

test('failure replies are fixed and distinct (answered in the browser, no server call)', () => {
  const zh = ['denied', 'unsupported', 'unavailable', 'declined'].map((r) => locateFailureReply(r as any, 'zh-TW'));
  assert.equal(new Set(zh).size, 4);
  assert.match(zh[0], /位置權限是關閉的/);
  assert.match(zh[1], /不能提供位置/);
  assert.match(zh[2], /沒有取得你的位置/);
  assert.match(zh[3], /不使用你的位置/);
  for (const r of ['denied', 'unsupported', 'unavailable', 'declined']) assert.ok(locateFailureReply(r as any, 'en').length > 20);
});

/* ─────────────────────────── 模型 ─────────────────────────── */

test('model prompt: nearby block has names and distances, never coordinates; weather is outside', () => {
  const ctx = ctxWith(nearby({ places: [...nearby().places, { kind: 'bike', name: '臺北車站(忠孝)', distanceM: 120, bikes: 5, docks: 8 }], searched: ['train', 'hsr', 'metro', 'bike'] }));
  const prompt = buildSystemPrompt(ctx, NOW);
  assert.match(prompt, /Nearby \(the user's own location/);
  assert.match(prompt, /- nearest metro or light-rail station: 台北車站 \(板南線、淡水信義線\), 300 m straight-line, ~4 min walk/);
  assert.match(prompt, /- nearest YouBike dock: 臺北車站\(忠孝\), 120 m straight-line, ~2 min walk, 5 bikes to rent, 8 empty docks/);
  assert.match(prompt, /Weather is "outside"/);
  assert.doesNotMatch(prompt, /\b25\.\d{2,}|\b121\.\d{2,}/);
  // 沒分享位置
  assert.match(buildSystemPrompt(ctxWith(undefined), NOW), /\(none: the user has not shared a location/);
  assert.match(nearbyDataBlock(nearby({ places: [], failed: ['hsr'] })), /- THSR station: data could not be read\n- metro or light-rail station: none within 10 km/);
});

test('model replies: distances, walking minutes and counts must match the nearby data', () => {
  const ctx = ctxWith(nearby());
  assert.deepEqual(findUngroundedFacts('最近的捷運站是台北車站，約 300 公尺，走路 4 分鐘。', ctx, NOW), []);
  assert.deepEqual(findUngroundedFacts('台北車站約 800 公尺。', ctx, NOW), ['800 公尺']);
  assert.deepEqual(findUngroundedFacts('高鐵站在 3.5 公里外。', ctx, NOW), ['3.5 公里']);
  // 範圍（10 公里）可以說
  assert.deepEqual(findUngroundedFacts('10 公里內都沒有捷運站。', ctxWith(nearby({ places: [] })), NOW), []);
});

test('http: local nearest answer needs no model; a follow-up goes to the model with names only', async () => {
  resetAssistantRateLimitForTests();
  const claims = mintClaims(NOW.getTime());
  const base = {
    method: 'POST',
    origin: 'https://taiwanrail.vercel.app',
    requestHost: 'taiwanrail.vercel.app',
    authorization: '',
    cookieHeader: `${GATE_COOKIE_NAME}=${claims.jti}`,
    ticketHeader: signGateTicket(claims, SECRET),
    clientKey: 'k-location',
  };
  // 瀏覽器（或冒充的請求）就算塞了座標，也送不到模型
  const raw = { lang: 'zh-TW', transport: 'train', nearby: { ...nearby(), lat: 25.0463, lon: 121.5174 } };
  let called = false;
  const local = await runRailAssistantHttp(
    { ...base, body: { message: '離我最近的捷運站', context: raw } },
    { gateSecret: SECRET, now: NOW, callModel: async () => { called = true; return '{}'; } },
  );
  assert.equal(local.status, 200);
  assert.equal(called, false);
  assert.match((local.body as any).reply.text, /台北車站/);

  let prompt = '';
  const followUp = await runRailAssistantHttp(
    { ...base, body: { message: '那我要去搭板南線，從那裡出發好嗎？', context: raw } },
    {
      gateSecret: SECRET,
      now: NOW,
      callModel: async (messages) => {
        prompt = messages.map((m) => String(m.content)).join('\n');
        return '{"scope":"rail","text":"可以，離你最近的捷運站是台北車站，直線約 300 公尺，板南線就在那裡搭。","trains":[]}';
      },
    },
  );
  assert.equal(followUp.status, 200);
  assert.match(prompt, /台北車站/);
  assert.doesNotMatch(prompt, /25\.0463|121\.5174/);
  assert.equal((followUp.body as any).reply.text, '可以，離你最近的捷運站是台北車站，直線約 300 公尺，板南線就在那裡搭。');
});

/* ─────────────────────────── 瀏覽器定位 ─────────────────────────── */

type GeoOutcome = { ok: { latitude: number; longitude: number; accuracy: number } } | { error: number } | 'silent';

function fakeNavigator(outcome: GeoOutcome | null, permission: string = 'prompt') {
  const calls: any[] = [];
  const nav: any = {
    permissions: { query: async () => ({ state: permission }) },
  };
  if (outcome !== null) {
    nav.geolocation = {
      getCurrentPosition: (ok: (p: any) => void, fail: (e: any) => void, opts: any) => {
        calls.push(opts);
        if (outcome === 'silent') return;
        if ('ok' in outcome) ok({ coords: outcome.ok });
        else fail({ code: outcome.error });
      },
    };
  }
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
  return calls;
}

test('browser: denied, no GPS, timeout, and success; a fix is never kept for query logs or storage', async () => {
  const writes: string[] = [];
  (globalThis as any).localStorage = {
    getItem: () => null,
    setItem: (k: string) => { writes.push(k); },
    removeItem: () => {},
  };
  const { locateForAssistant, locationBlocked, locationAlreadyAllowed } = await import('../src/lib/assistantNearby.ts');
  const { getCurrentGeo, getLogGeo } = await import('../src/lib/geo.ts');

  fakeNavigator(null);
  assert.deepEqual(await locateForAssistant(), { ok: false, reason: 'unsupported' });
  assert.equal(await locationBlocked(), 'unsupported');

  fakeNavigator({ error: 1 }, 'denied');
  assert.equal(await locationBlocked(), 'denied');
  assert.equal(await locationAlreadyAllowed(), false);
  assert.deepEqual(await locateForAssistant(), { ok: false, reason: 'denied' });

  fakeNavigator({ error: 2 });
  assert.deepEqual(await locateForAssistant(), { ok: false, reason: 'unavailable' });
  fakeNavigator({ error: 3 });
  assert.deepEqual(await locateForAssistant(), { ok: false, reason: 'unavailable' });
  // 使用者一直不回應詢問、瀏覽器也不回呼：自己的上限到了算失敗
  fakeNavigator('silent');
  assert.deepEqual(await locateForAssistant(1, 5), { ok: false, reason: 'unavailable' });

  const calls = fakeNavigator({ ok: { latitude: 25.0463, longitude: 121.5174, accuracy: 25 } }, 'granted');
  assert.equal(await locationAlreadyAllowed(), true);
  assert.equal(await locationBlocked(), null);
  const fix = await locateForAssistant();
  assert.ok(fix.ok);
  assert.equal(calls.at(-1).maximumAge, 0, 'never an old cached position');
  // 查詢紀錄讀的 geo.ts 位置、記住的位置、偏好都沒動
  assert.equal(getCurrentGeo(), null);
  assert.equal(getLogGeo(), null);
  assert.deepEqual(writes, []);
  delete (globalThis as any).localStorage;
});

test('browser: nearest stations from the committed station files; far away finds none; a missing file is "unreadable"', { timeout: 60_000 }, async () => {
  const realFetch = globalThis.fetch;
  let broken: string[] = [];
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (!url.startsWith('/data/') || broken.some((b) => url.includes(b))) return new Response('', { status: 404 });
    try {
      return new Response(await readFile(join('public', url)), { status: 200, headers: { 'content-type': 'application/json' } });
    } catch {
      return new Response('', { status: 404 });
    }
  }) as typeof fetch;
  try {
    const { findNearby } = await import('../src/lib/assistantNearby.ts');
    // 臺北車站前
    const fix = { lat: 25.0466, lon: 121.5172, accuracyM: 24, at: NOW };

    // 台鐵、高鐵站點檔讀不到（讀不到的不會被快取）：只有那兩種算讀不到
    broken = ['tra-stations', 'thsr-stations'];
    const partial = await findNearby(fix, ['train', 'hsr'], true);
    assert.deepEqual(partial.failed.sort(), ['hsr', 'train']);
    assert.deepEqual(partial.places, []);
    assert.match(answerNearbyLocally('離我最近的高鐵站', partial, 'zh-TW')!, /高鐵站的資料暫時讀不到。$/);
    broken = [];

    const n = await findNearby(fix, ['train', 'hsr', 'metro', 'bus'], true);
    assert.deepEqual(n.failed, []);
    assert.equal(n.at, NOW.toISOString());
    assert.equal(n.accuracyM, 20);
    const by = Object.fromEntries(n.places.map((p) => [p.kind, p]));
    assert.equal(by.train.name, '臺北');
    assert.equal(by.hsr.name, '台北');
    assert.equal(by.metro.name, '台北車站');
    assert.match(by.metro.line ?? '', /板南線/);
    assert.match(by.metro.line ?? '', /淡水信義線/);
    assert.ok(by.bus && by.bus.distanceM <= NEARBY_MAX_M.bus);
    for (const p of n.places) assert.ok(p.distanceM < 1_000, `${p.kind} ${p.distanceM}`);
    assert.doesNotMatch(JSON.stringify(n), /25\.04|121\.51/);

    // 綠島：捷運、公車、高鐵都太遠
    const island = await findNearby({ lat: 22.66, lon: 121.49, accuracyM: 50, at: NOW }, ['hsr', 'metro', 'bus'], true);
    assert.deepEqual(island.failed, []);
    assert.deepEqual(island.places, []);
    assert.equal(
      answerNearbyLocally('離我最近的捷運站', island, 'zh-TW'),
      '依你 10:00 的位置：你附近 10 公里內沒有捷運／輕軌站。',
    );
    assert.match(answerNearbyLocally('附近的公車站', island, 'zh-TW')!, /2 公里內沒有公車站牌/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
