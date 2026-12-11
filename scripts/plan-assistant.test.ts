/**
 * AI 乘車助理在「規劃」分頁（src/lib/planAssistant.ts、planAssistantBuild.ts 與 railAssistant.ts
 * 的 plan 分支）的邊界：只用這次規劃到的路線回答，不讓模型編出時間、「N 分」或票價，
 * 票價只有整條路線都有價錢時才算，範圍外固定回覆，送來的資料重新驗證。模型一律用假的 callModel。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RouteResult } from '../src/lib/api.ts';
import {
  answerLocally,
  assistantCopy,
  buildSystemPrompt,
  findUngroundedFacts,
  interpretModelReply,
  sanitizeAssistantContext,
  type AssistantContext,
} from '../src/lib/railAssistant.ts';
import { answerPlanLocally, detectPlanIntent, planCopy, sanitizePlanData, type PlanAssistantData } from '../src/lib/planAssistant.ts';
import { buildPlanAssistantData } from '../src/lib/planAssistantBuild.ts';
import { resetAssistantRateLimitForTests, runRailAssistantHttp } from '../src/lib/railAssistantHttp.ts';
import { GATE_COOKIE_NAME, mintClaims, signGateTicket } from '../src/lib/gateTicketCrypto.ts';

// 台北 10:00
const NOW = new Date('2026-12-11T02:00:00Z');
const SECRET = 'test-gate-secret-for-plan-assistant-0123456789';
const at = (hhmm: string) => `2026-12-11T${hhmm}:00+08:00`;

function routes(): RouteResult[] {
  return [
    {
      travelTimeSec: 2400, startTime: at('10:00'), endTime: at('10:40'), transfers: 1, raw: {},
      legs: [
        { mode: 'pedestrian', fromName: '起點', toName: '南京三民', durationSec: 300, raw: {} },
        { mode: 'MRT', lineName: '松山新店線', fromName: '南京三民', toName: '中山', departTime: at('10:05'), arriveTime: at('10:20'), fare: 25, raw: {} },
        { mode: 'Bus', lineName: '307', fromName: '中山', toName: '西門', departTime: at('10:25'), arriveTime: at('10:38'), fare: 15, raw: {} },
        { mode: 'pedestrian', fromName: '西門', toName: '終點', durationSec: 120, raw: {} },
      ],
    },
    {
      travelTimeSec: 3000, startTime: at('10:00'), endTime: at('10:50'), transfers: 0, raw: {},
      legs: [
        { mode: 'pedestrian', fromName: '起點', toName: '民生社區', durationSec: 600, raw: {} },
        { mode: 'Bus', lineName: '棕9', fromName: '民生社區', toName: '西門', departTime: at('10:12'), arriveTime: at('10:45'), raw: {} },
      ],
    },
    {
      travelTimeSec: 1500, startTime: at('10:00'), endTime: at('10:25'), transfers: 0, raw: {},
      legs: [
        { mode: 'YOXI', fromName: '起點', toName: '南京復興', durationSec: 360, raw: {} },
        { mode: 'MRT', lineName: '板南線', fromName: '南京復興', toName: '西門', departTime: at('10:08'), arriveTime: at('10:20'), fare: 20, raw: {} },
      ],
    },
  ];
}

function plan(): PlanAssistantData {
  return buildPlanAssistantData({ origin: '我的位置', destination: '西門町', results: routes(), tab: 'transit', searchedAt: '10:00', preference: 'fast' });
}

function ctx(data?: PlanAssistantData, lang: 'zh-TW' | 'en' = 'zh-TW'): AssistantContext {
  return sanitizeAssistantContext({ lang, transport: 'plan', plan: data });
}

test('build: routes grouped into the planner tabs, numbered as on screen, fares only when complete', () => {
  const data = plan();
  assert.equal(data.tab, 'transit');
  assert.deepEqual(data.routes.map((r) => `${r.tab}${r.n}`), ['transit1', 'transit2', 'taxi1']);
  const [a, b, c] = data.routes;
  assert.equal(a.travelMin, 40);
  assert.equal(a.start, '10:00');
  assert.equal(a.fare, 40);
  assert.equal(b.fare, undefined); // 棕9 沒票價，就沒有總價
  assert.equal(c.fare, 20);
  assert.deepEqual(a.legs.map((l) => l.kind), ['walk', 'metro', 'bus', 'walk']);
  assert.equal(a.legs[1].dep, '10:05');
  assert.equal(a.legs[0].min, 5);
  assert.equal(buildPlanAssistantData({ origin: 'A', destination: 'B', results: [], preference: 'fast' }).noRoutes, true);
  assert.deepEqual(buildPlanAssistantData({ origin: 'A', destination: 'B', results: null, preference: 'fast' }).routes, []);
});

test('intents: one clear question per rule, mixed ones go to the model', () => {
  assert.equal(detectPlanIntent('哪條最快？'), 'fastest');
  assert.equal(detectPlanIntent('最便宜要多少錢'), 'cheapest');
  assert.equal(detectPlanIntent('什麼時候出發？'), 'leave');
  assert.equal(detectPlanIntent('要多久？'), 'duration');
  assert.equal(detectPlanIntent('票價多少'), 'fare');
  assert.equal(detectPlanIntent('要轉乘幾次'), 'transfers');
  assert.equal(detectPlanIntent('要走多久'), 'walk');
  assert.equal(detectPlanIntent('最快又最便宜的是哪條'), null);
  assert.equal(detectPlanIntent('悠遊卡可以搭計程車嗎'), null);
});

test('local answers come straight from the routes on the open tab', () => {
  const data = plan();
  assert.equal(
    answerPlanLocally('哪條最快？', data, 'zh-TW', '10:00'),
    '「大眾運輸」第 1 條最快：約 40 分鐘（10:00–10:40），轉乘 1 次，搭 捷運 松山新店線 › 公車 307。另外「計程車接駁」分頁有更快的，約 25 分鐘。',
  );
  assert.equal(
    answerPlanLocally('最便宜的是哪條？', data, 'zh-TW', '10:00'),
    '「大眾運輸」第 1 條最便宜：NT$40，約 40 分鐘（10:00–10:40），轉乘 1 次，搭 捷運 松山新店線 › 公車 307。另外 1 條沒有完整票價，沒有算進來。',
  );
  assert.equal(
    answerPlanLocally('什麼時候出發？', data, 'zh-TW', '10:00'),
    '「大眾運輸」第 1 條：約 5 分鐘後從南京三民搭 捷運 松山新店線（表定 10:05）。出發前要先走約 5 分鐘到站。',
  );
  assert.match(answerPlanLocally('什麼時候出發？', data, 'zh-TW', '10:30')!, /已經過了，建議重新規劃/);
  assert.match(answerPlanLocally('要轉乘幾次', data, 'zh-TW', '10:00')!, /^轉乘最少的是「大眾運輸」第 2 條：約 50 分鐘（10:00–10:50），不用轉乘，搭 公車 棕9。$/);
  assert.equal(answerPlanLocally('要走多久', data, 'zh-TW', '10:00'), '「大眾運輸」第 1 條步行合計約 7 分鐘。');
  assert.match(answerPlanLocally('票價多少', { ...data, tab: 'taxi' }, 'zh-TW', '10:00')!, /NT\$20。只算搭車的部分，不含計程車或單車的費用。/);
  assert.match(answerPlanLocally('How long is it?', data, 'en', '10:00')!, /^Transit route 1 takes about 40 min/);
});

test('no route or no search: never guesses', () => {
  assert.equal(answerPlanLocally('哪條最快？', undefined, 'zh-TW', '10:00'), planCopy('zh-TW').needSearch);
  const none = buildPlanAssistantData({ origin: 'A', destination: 'B', results: [], preference: 'fast' });
  assert.equal(answerPlanLocally('哪條最快？', none, 'zh-TW', '10:00'), planCopy('zh-TW').noTrains);
  const onlyUnpriced = sanitizePlanData({ origin: 'A', destination: 'B', preference: 'fast', tab: 'transit', routes: [{ tab: 'transit', n: 1, transfers: 0, legs: [] }] })!;
  assert.match(answerPlanLocally('最便宜的是哪條？', onlyUnpriced, 'zh-TW', '10:00')!, /沒辦法比較哪條最便宜/);
  const reply = answerLocally('哪條最快？', ctx(), NOW)!;
  assert.equal(reply.source, 'local');
  assert.deepEqual(reply.trains, []);
  assert.match(reply.text, /規劃路線/);
  assert.equal(answerLocally('悠遊卡可以搭計程車嗎？', ctx(plan()), NOW), null);
});

test('sanitize: bad fields dropped, text cleaned, search and trains ignored on the plan tab', () => {
  const c = sanitizeAssistantContext({
    lang: 'zh-TW',
    transport: 'plan',
    search: { origin: '臺北', destination: '高雄', date: '2026-12-11' },
    outbound: [{ no: '123', type: '自強', dep: '10:00', arr: '14:00' }],
    plan: {
      origin: '<b>西門</b>',
      destination: '台北101',
      preference: 'nope',
      tab: 'boat',
      routes: [
        { tab: 'transit', n: 1, travelMin: 30, start: '10:00', end: '25:99', fare: 99999, transfers: 1, legs: [{ kind: 'rocket', line: '<script>', dep: '10:05', min: -3 }] },
        { tab: 'space', n: 1, transfers: 0, legs: [] },
      ],
    },
  });
  assert.equal(c.search, undefined);
  assert.deepEqual(c.outbound, []);
  const p = c.plan!;
  assert.doesNotMatch(p.origin, /[<>]/);
  assert.equal(p.preference, 'fast');
  assert.equal(p.tab, undefined);
  assert.equal(p.routes.length, 1);
  assert.equal(p.routes[0].end, undefined);
  assert.equal(p.routes[0].fare, undefined);
  assert.equal(p.routes[0].legs[0].kind, 'other');
  assert.equal(p.routes[0].legs[0].min, undefined);
  assert.doesNotMatch(p.routes[0].legs[0].line ?? '', /[<>]/);
});

test('copy and prompt: planner wording, route data block, fares never guessed', () => {
  assert.match(assistantCopy('zh-TW', 'plan').outside, /「規劃」查到的路線/);
  assert.match(assistantCopy('zh-TW', 'plan').guard, /規劃結果/);
  assert.equal(assistantCopy('zh-TW', 'plan').failed, assistantCopy('zh-TW').failed);
  const prompt = buildSystemPrompt(ctx(plan()), NOW);
  assert.match(prompt, /trip planner \(規劃\) tab/);
  assert.match(prompt, /Trip: 我的位置 → 西門町, searched at 10:00 for leaving now, sorted for fastest/);
  assert.match(prompt, /Tab open on screen: Transit/);
  assert.match(prompt, /Transit route 1 \| 40 min \| 10:00–10:40 \| 1 transfer \| fare NT\$40 \| first ride leaves in 5 min/);
  assert.match(prompt, /Transit route 2 \| 50 min \| 10:00–10:50 \| 0 transfers \| fare: not complete in the data/);
  assert.match(prompt, /- metro 松山新店線 \| 南京三民 → 中山 \| 10:05-10:20 \| 15 min \| NT\$25/);
  assert.match(prompt, /never add up its legs or guess one/);
  assert.match(buildSystemPrompt(ctx(), NOW), /No route has been planned yet/);
});

test('grounding: times, minutes, fares and differences must come from the routes', () => {
  const c = ctx(plan());
  assert.deepEqual(findUngroundedFacts('第 1 條約 40 分鐘，比第 2 條快 10 分鐘，票價 40 元，10:05 從南京三民上車。', c, NOW), []);
  assert.deepEqual(findUngroundedFacts('約 5 分鐘後出發，步行約 7 分鐘。', c, NOW), []);
  assert.deepEqual(findUngroundedFacts('計程車接駁比較貴，多 NT$20。', c, NOW), []); // 40 − 20
  assert.deepEqual(findUngroundedFacts('約 35 分鐘就到。', c, NOW), ['35 分鐘']);
  assert.deepEqual(findUngroundedFacts('計程車約 NT$150。', c, NOW), ['NT$150']);
  assert.deepEqual(findUngroundedFacts('10:15 有一班。', c, NOW), ['10:15']);
  assert.deepEqual(findUngroundedFacts('約 5 分鐘到。', ctx(), NOW), ['5 分鐘']);

  const tra = sanitizePlanData({
    origin: 'A', destination: 'B', preference: 'fast', tab: 'transit',
    routes: [{ tab: 'transit', n: 1, travelMin: 75, transfers: 0, legs: [{ kind: 'tra', line: '區間車 1234', dep: '10:10', arr: '11:25', min: 75 }] }],
  });
  const tc = ctx(tra);
  assert.deepEqual(findUngroundedFacts('搭 1234 次，約 1 小時 15 分鐘。', tc, NOW), []);
  assert.deepEqual(findUngroundedFacts('搭 1236 次。', tc, NOW), ['1236 次']);
});

test('model replies: grounded text passes, invented numbers blocked, outside gets planner wording', () => {
  const c = ctx(plan());
  const ok = interpretModelReply('{"scope":"rail","text":"想少轉乘就選第 2 條，約 50 分鐘，但沒有完整票價。","trains":["123"]}', c, NOW);
  assert.equal(ok.source, 'model');
  assert.deepEqual(ok.trains, []);
  const bad = interpretModelReply('{"scope":"rail","text":"搭計程車約 18 分鐘就到。","trains":[]}', c, NOW);
  assert.equal(bad.source, 'guard');
  assert.equal(bad.text, assistantCopy('zh-TW', 'plan').guard);
  assert.equal(interpretModelReply('{"scope":"outside"}', c, NOW).text, assistantCopy('zh-TW', 'plan').outside);
});

test('http: plan context goes through the same gate; local answer without a model', async () => {
  resetAssistantRateLimitForTests();
  const claims = mintClaims(NOW.getTime());
  const base = {
    method: 'POST',
    origin: 'https://taiwanrail.vercel.app',
    requestHost: 'taiwanrail.vercel.app',
    authorization: '',
    cookieHeader: `${GATE_COOKIE_NAME}=${claims.jti}`,
    ticketHeader: signGateTicket(claims, SECRET),
    clientKey: 'k-plan',
  };
  let called = false;
  const res = await runRailAssistantHttp(
    { ...base, body: { message: '要走多久', context: { lang: 'zh-TW', transport: 'plan', plan: plan() } } },
    { gateSecret: SECRET, now: NOW, callModel: async () => { called = true; return '{}'; } },
  );
  assert.equal(res.status, 200);
  assert.equal(called, false);
  assert.equal((res.body as any).reply.text, '「大眾運輸」第 1 條步行合計約 7 分鐘。');

  const noKey = await runRailAssistantHttp(
    { ...base, body: { message: '悠遊卡可以搭計程車嗎？', context: { lang: 'zh-TW', transport: 'plan', plan: plan() } } },
    { gateSecret: SECRET, now: NOW },
  );
  assert.equal((noKey.body as any).reply.text, assistantCopy('zh-TW', 'plan').unavailable);

  const denied = await runRailAssistantHttp(
    { ...base, ticketHeader: '', body: { message: '要走多久', context: { lang: 'zh-TW', transport: 'plan', plan: plan() } } },
    { gateSecret: SECRET, now: NOW },
  );
  assert.equal(denied.status, 401);
});
