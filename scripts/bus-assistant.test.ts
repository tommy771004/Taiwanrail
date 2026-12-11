/**
 * AI 乘車助理在「公車」分頁（src/lib/busAssistant.ts 與 railAssistant.ts 的 bus 分支）的邊界：
 * 只用畫面上的站牌、路線、常用或附近站位回答，不讓模型編出時間、「N 分」或票價（公車沒有
 * 票價資料，任何金額都擋），範圍外固定回覆，送來的資料重新驗證。模型一律用假的 callModel。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  answerLocally,
  assistantCopy,
  buildSystemPrompt,
  findUngroundedFacts,
  interpretModelReply,
  sanitizeAssistantContext,
  type AssistantContext,
} from '../src/lib/railAssistant.ts';
import {
  answerBusLocally,
  busCopy,
  busHasData,
  detectBusIntent,
  findRouteInMessage,
  sanitizeBusData,
  type BusAssistantData,
} from '../src/lib/busAssistant.ts';
import { resetAssistantRateLimitForTests, runRailAssistantHttp } from '../src/lib/railAssistantHttp.ts';
import { GATE_COOKIE_NAME, mintClaims, signGateTicket } from '../src/lib/gateTicketCrypto.ts';

// 台北 22:00
const NOW = new Date('2026-12-11T14:00:00Z');
const SECRET = 'test-gate-secret-for-bus-assistant-0123456789';

function stop(): BusAssistantData {
  return {
    view: 'stop',
    asOf: '21:58',
    etaState: 'ok',
    stop: {
      name: '捷運中山站',
      sides: [
        {
          heading: '往北',
          rows: [
            { route: '307', toward: '撫遠街', eta: { kind: 'minutes', min: 7 } },
            { route: '30', toward: '大直', eta: { kind: 'arriving' } },
            { route: '紅5', toward: '劍潭', eta: { kind: 'lastPassed' } },
          ],
        },
        {
          heading: '往南',
          rows: [
            { route: '307', toward: '板橋', eta: { kind: 'minutes', min: 12 } },
            { route: '藍1', toward: '捷運南港展覽館站', eta: { kind: 'scheduled', time: '22:30' } },
          ],
        },
      ],
    },
  };
}

function route(): BusAssistantData {
  return {
    view: 'route',
    asOf: '21:58',
    etaState: 'ok',
    route: {
      name: '307',
      city: '臺北市',
      toward: '板橋',
      otherToward: '撫遠街',
      stops: [
        { name: '撫遠街', eta: { kind: 'noService' } },
        { name: '捷運中山站', eta: { kind: 'minutes', min: 12 }, focus: true },
        { name: '西門', eta: { kind: 'minutes', min: 20 } },
      ],
    },
  };
}

const ctx = (bus: BusAssistantData | undefined, lang: 'zh-TW' | 'en' = 'zh-TW'): AssistantContext =>
  sanitizeAssistantContext({ lang, transport: 'bus', bus });

test('route names: longest match, digits do not run into other digits', () => {
  const names = ['30', '307', '紅5', '藍1'];
  assert.equal(findRouteInMessage('307 還要多久', names), '307');
  assert.equal(findRouteInMessage('30還要多久', names), '30');
  assert.equal(findRouteInMessage('How long until the 307?', names), '307');
  assert.equal(findRouteInMessage('紅５什麼時候來', names), '紅5');
  assert.equal(findRouteInMessage('3070 呢', names), null);
});

test('intents: one clear question per rule, mixed ones go to the model', () => {
  assert.equal(detectBusIntent('307 還要多久？'), 'next');
  assert.equal(detectBusIntent('哪班最快來？'), 'soonest');
  assert.equal(detectBusIntent('這站有哪些公車？'), 'which');
  assert.equal(detectBusIntent('公車票價多少？'), 'fare');
  assert.equal(detectBusIntent('還有公車嗎？'), 'last');
  assert.equal(detectBusIntent('How long until it reaches 西門?'), 'next');
  assert.equal(detectBusIntent('Which bus comes first?'), 'soonest');
  assert.equal(detectBusIntent('公車怎麼刷卡？'), null);
  assert.equal(detectBusIntent('307 還要多久，票價多少'), null);
});

test('stop page: answers come straight from the rows on screen', () => {
  const d = stop();
  assert.equal(answerBusLocally('307 還要多久？', d, 'zh-TW'), '307（往撫遠街）約 7 分鐘後到；307（往板橋）約 12 分鐘後到。（21:58 更新）');
  assert.equal(answerBusLocally('哪班最快來？', d, 'zh-TW'), '捷運中山站最快來的是30（往大直）進站中；307（往撫遠街）約 7 分鐘後到；307（往板橋）約 12 分鐘後到。（21:58 更新）');
  assert.equal(answerBusLocally('這站有哪些公車？', d, 'zh-TW'), '捷運中山站有 4 條路線：307、30、紅5、藍1。');
  assert.equal(answerBusLocally('紅5 還有車嗎？', d, 'zh-TW'), '紅5（往劍潭）末班車已過。');
  assert.equal(answerBusLocally('藍1 還要多久', d, 'zh-TW'), '藍1（往捷運南港展覽館站）尚未發車，表定 22:30 發車。（21:58 更新）');
  assert.equal(
    answerBusLocally('How long until the 307?', d, 'en'),
    '307 (toward 撫遠街): in about 7 min; 307 (toward 板橋): in about 12 min. (updated 21:58)',
  );
});

test('route page: the stop the rider came from, or the stop they name', () => {
  const d = route();
  assert.equal(answerBusLocally('還要多久', d, 'zh-TW'), '307（往板橋）在捷運中山站：約 12 分鐘後到。（21:58 更新）');
  assert.equal(answerBusLocally('到西門還要多久', d, 'zh-TW'), '307（往板橋）在西門：約 20 分鐘後到。（21:58 更新）');
  const noFocus = route();
  noFocus.route!.stops[1].focus = undefined;
  assert.match(answerBusLocally('還要多久', noFocus, 'zh-TW')!, /你要在哪一站上車/);
});

test('never guesses: no fare data, stale or missing readings, nothing open', () => {
  assert.match(answerBusLocally('公車票價多少？', stop(), 'zh-TW')!, /沒有公車票價資料/);
  assert.doesNotMatch(answerBusLocally('公車票價多少？', stop(), 'zh-TW')!, /\d/);
  const expired = stop();
  expired.etaState = 'expired';
  assert.equal(answerBusLocally('307 還要多久？', expired, 'zh-TW'), busCopy('zh-TW').noTrains);
  assert.equal(answerBusLocally('307 還要多久？', undefined, 'zh-TW'), busCopy('zh-TW').needSearch);
  const failed = stop();
  failed.etaState = 'error';
  assert.match(answerBusLocally('307 還要多久？', failed, 'zh-TW')!, /這是 21:58 的讀數，剛才更新失敗/);
  const nearby: BusAssistantData = { view: 'nearby', nearby: [{ name: '捷運中山站', distanceM: 120, routes: ['307', '30'] }] };
  assert.equal(answerBusLocally('307 還要多久？', nearby, 'zh-TW'), '附近可以搭 307 的站牌：捷運中山站。點站牌就能看到它還要多久來。');
});

test('sanitize: bad fields dropped, text cleaned, search and trains ignored on the bus tab', () => {
  const c = sanitizeAssistantContext({
    lang: 'zh-TW',
    transport: 'bus',
    search: { origin: '臺北', destination: '高雄', date: '2026-12-11', tripType: 'one-way' },
    outbound: [{ no: '123', type: '自強', dep: '10:00', arr: '14:00' }],
    bus: {
      view: 'stop',
      asOf: '25:99',
      etaState: 'weird',
      stop: {
        name: '<b>中山</b>',
        sides: [
          { heading: '往北', rows: [{ route: '307', eta: { kind: 'minutes', min: 7.5 } }, { route: '', eta: { kind: 'arriving' } }, { route: '30', eta: { kind: 'scheduled', time: 'soon' } }] },
          { rows: [] },
        ],
      },
    },
  });
  assert.equal(c.search, undefined);
  assert.deepEqual(c.outbound, []);
  assert.deepEqual(c.bus, {
    view: 'stop',
    stop: { name: 'b 中山 /b', sides: [{ heading: '往北', rows: [{ route: '307', eta: { kind: 'none' } }, { route: '30', eta: { kind: 'notDeparted' } }] }] },
  });
  assert.equal(sanitizeBusData({ view: 'map' }), undefined);
  assert.equal(busHasData(sanitizeBusData({ view: 'favs', favs: [] })), false);
});

test('copy and prompt: bus wording, screen data block, no fares or timetables', () => {
  const c = ctx(stop());
  assert.equal(assistantCopy('zh-TW', 'bus').outside, busCopy('zh-TW').outside);
  const prompt = buildSystemPrompt(c, NOW);
  assert.match(prompt, /city bus \(公車\) tab/);
  assert.match(prompt, /There is no fare data/);
  assert.match(prompt, /307 toward 撫遠街 \| 7 min/);
  assert.match(prompt, /藍1 toward 捷運南港展覽館站 \| not departed, scheduled 22:30/);
  assert.match(prompt, /Arrival readings as of 21:58/);
  assert.match(buildSystemPrompt(ctx(undefined), NOW), /No stop or route is open/);
});

test('grounding: minutes and times must be on screen, any fare is blocked', () => {
  const c = ctx(stop());
  assert.deepEqual(findUngroundedFacts('307 往撫遠街大約 7 分鐘後到，往板橋 12 分。', c, NOW), []);
  assert.deepEqual(findUngroundedFacts('藍1 表定 22:30 發車。', c, NOW), []);
  assert.deepEqual(findUngroundedFacts('307 大概 8 分鐘到（前後一分鐘可接受）。', c, NOW), []);
  assert.deepEqual(findUngroundedFacts('307 約 25 分鐘後到。', c, NOW), ['25 分鐘']);
  assert.deepEqual(findUngroundedFacts('末班車 23:10。', c, NOW), ['23:10']);
  assert.deepEqual(findUngroundedFacts('票價 15 元。', c, NOW), ['15 元']);
});

test('model replies: grounded text passes, invented numbers blocked, outside gets bus wording', () => {
  const c = ctx(stop());
  const ok = interpretModelReply('{"scope":"rail","text":"往板橋的 307 約 12 分鐘後到，上車記得刷卡。","trains":[]}', c, NOW);
  assert.equal(ok.source, 'model');
  const bad = interpretModelReply('{"scope":"rail","text":"307 每 10 分鐘一班。","trains":[]}', c, NOW);
  assert.equal(bad.source, 'guard');
  assert.equal(bad.text, assistantCopy('zh-TW', 'bus').guard);
  assert.equal(interpretModelReply('{"scope":"outside"}', c, NOW).text, assistantCopy('zh-TW', 'bus').outside);
  assert.equal(answerLocally('307 還要多久？', c, NOW)?.source, 'local');
});

test('http: bus context goes through the same gate; local answer without a model', async () => {
  resetAssistantRateLimitForTests();
  const claims = mintClaims(NOW.getTime());
  const base = {
    method: 'POST',
    origin: 'https://taiwanrail.vercel.app',
    requestHost: 'taiwanrail.vercel.app',
    authorization: '',
    cookieHeader: `${GATE_COOKIE_NAME}=${claims.jti}`,
    ticketHeader: signGateTicket(claims, SECRET),
    clientKey: 'k-bus',
  };
  let called = false;
  const res = await runRailAssistantHttp(
    { ...base, body: { message: '30 還要多久', context: { lang: 'zh-TW', transport: 'bus', bus: stop() } } },
    { gateSecret: SECRET, now: NOW, callModel: async () => { called = true; return '{}'; } },
  );
  assert.equal(res.status, 200);
  assert.equal(called, false);
  assert.equal((res.body as any).reply.text, '30（往大直）進站中。（21:58 更新）');

  const noKey = await runRailAssistantHttp(
    { ...base, body: { message: '公車怎麼刷卡？', context: { lang: 'zh-TW', transport: 'bus', bus: stop() } } },
    { gateSecret: SECRET, now: NOW },
  );
  assert.equal((noKey.body as any).reply.text, assistantCopy('zh-TW', 'bus').unavailable);

  const denied = await runRailAssistantHttp(
    { ...base, ticketHeader: '', body: { message: '30 還要多久', context: { lang: 'zh-TW', transport: 'bus', bus: stop() } } },
    { gateSecret: SECRET, now: NOW },
  );
  assert.equal(denied.status, 401);
});
