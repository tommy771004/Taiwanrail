/**
 * AI 乘車助理在捷運分頁（src/lib/metroAssistant.ts 與 railAssistant.ts 的 metro 分支）的邊界：
 * 只用畫面上的到站看板或站到站結果回答，不讓模型編出時間、「N 分」或票價，
 * 範圍外固定回覆，送來的資料重新驗證。模型一律用假的 callModel。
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
  answerMetroLocally,
  detectMetroIntent,
  metroCopy,
  sanitizeMetroData,
  type MetroAssistantData,
} from '../src/lib/metroAssistant.ts';
import { resetAssistantRateLimitForTests, runRailAssistantHttp } from '../src/lib/railAssistantHttp.ts';
import { GATE_COOKIE_NAME, mintClaims, signGateTicket } from '../src/lib/gateTicketCrypto.ts';

// 台北 10:00
const NOW = new Date('2026-12-11T02:00:00Z');
const SECRET = 'test-gate-secret-for-metro-assistant-0123456789';

function board(): MetroAssistantData {
  return {
    system: '台北捷運',
    mode: 'board',
    alerts: [],
    board: {
      station: '台北車站',
      lines: [
        {
          line: '淡水信義線',
          directions: [
            { heading: '往 淡水', platform: '1', trains: [{ minutes: 2, live: true }, { minutes: 8, live: false, time: '10:08' }], first: '06:00', last: '24:00', crowd: { level: 3, hour: 10 } },
            { heading: '往 象山', platform: '2', trains: [{ minutes: 0, live: true }], first: '06:02', last: '00:20' },
          ],
        },
        {
          line: '板南線',
          directions: [
            { heading: '往 南港展覽館', trains: [{ minutes: 4, live: false, time: '10:04' }], first: '06:00', last: '24:00' },
          ],
        },
      ],
    },
  };
}

function trip(): MetroAssistantData {
  return {
    system: '台北捷運',
    mode: 'od',
    alerts: [],
    trip: {
      origin: '台北車站',
      destination: '淡水',
      fares: [{ label: '全票', price: 50 }, { label: '學生', price: 40 }],
      travelMin: 36,
      legs: [{ line: '淡水信義線', from: '台北車站', to: '淡水', stops: 17, rideMin: 36 }],
      transfers: [],
      departures: [
        { dep: '09:50', arr: '10:26', heading: '淡水' },
        { dep: '10:06', arr: '10:42', heading: '淡水' },
        { dep: '10:14', arr: '10:50', heading: '北投' },
        { dep: '23:58', arr: '00:34', heading: '淡水' },
      ],
      headways: [],
      platform: '1',
    },
  };
}

function ctx(metro?: MetroAssistantData, lang: 'zh-TW' | 'en' = 'zh-TW'): AssistantContext {
  return sanitizeAssistantContext({ lang, transport: 'metro', metro });
}

test('sanitize: metro data is rebuilt field by field; rail fields are dropped on the metro tab', () => {
  const raw: any = trip();
  raw.trip.departures.push({ dep: '25:99' }, { dep: '<b>10:30</b>' });
  raw.trip.fares.push({ label: '假的', price: -5 });
  raw.trip.origin = '台北<script>車站';
  const c = sanitizeAssistantContext({ lang: 'zh-TW', transport: 'metro', metro: raw, search: { origin: 'A', destination: 'B', date: '2026-12-11' }, outbound: [{ no: '1', dep: '10:00', arr: '11:00' }] });
  assert.equal(c.transport, 'metro');
  assert.equal(c.search, undefined);
  assert.deepEqual(c.outbound, []);
  assert.doesNotMatch(c.metro?.trip?.origin ?? '', /[<>]/);
  assert.deepEqual(c.metro?.trip?.fares, [{ label: '全票', price: 50 }, { label: '學生', price: 40 }]);
  assert.equal(c.metro?.trip?.departures.length, 4);
  // 台鐵分頁送 metro 也不收
  assert.equal(sanitizeAssistantContext({ lang: 'zh-TW', transport: 'train', metro: trip() }).metro, undefined);
  assert.equal(sanitizeMetroData({ mode: 'board' }), undefined);
  assert.equal(sanitizeMetroData('x'), undefined);
});

test('intents: one clear intent or none', () => {
  assert.equal(detectMetroIntent('下一班幾分到？'), 'next');
  assert.equal(detectMetroIntent('末班車幾點？'), 'last');
  assert.equal(detectMetroIntent('首班車幾點？'), 'first');
  assert.equal(detectMetroIntent('票價多少？'), 'fare');
  assert.equal(detectMetroIntent('要坐多久？'), 'duration');
  assert.equal(detectMetroIntent('還有幾班？'), 'count');
  assert.equal(detectMetroIntent('捷運可以刷悠遊卡嗎？'), null);
  assert.equal(detectMetroIntent('下一班和末班各是幾點？'), null);
});

test('board: next train per direction, live vs scheduled, line ends skipped', () => {
  const text = answerMetroLocally('下一班幾分到？', board(), 'zh-TW', '10:00')!;
  assert.match(text, /台北車站站接下來的車/);
  assert.match(text, /淡水信義線 往 淡水（1 月台）：約 2 分到站（即時），再下一班表定 10:08，約 8 分後/);
  assert.match(text, /往 象山（2 月台）：進站中（即時）/);
  assert.match(text, /板南線 往 南港展覽館：表定 10:04，約 4 分後/);

  const last = answerMetroLocally('末班車幾點？', board(), 'zh-TW', '10:00')!;
  assert.match(last, /往 象山：00:20/);
  assert.match(answerMetroLocally('首班車幾點？', board(), 'zh-TW', '10:00')!, /往 淡水：06:00/);

  const ended = board();
  ended.board!.lines[0].directions[0] = { heading: '往 淡水', lineEnd: true, trains: [] };
  assert.doesNotMatch(answerMetroLocally('下一班幾分到？', ended, 'zh-TW', '10:00')!, /往 淡水/);

  // 看板沒有票價：指去站到站，不編數字
  assert.match(answerMetroLocally('票價多少？', board(), 'zh-TW', '10:00')!, /站到站/);
  assert.match(answerMetroLocally('When is the next train?', board(), 'en', '10:00')!, /in about 2 min \(live\)/);
});

test('trip: next leaves after now, last, fares, ride time, count', () => {
  const next = answerMetroLocally('下一班幾點？', trip(), 'zh-TW', '10:00')!;
  assert.match(next, /下一班是往淡水的車，在 1 號月台搭，表定 10:06 開（約 6 分後）、10:42 到。再下一班 10:14。/);
  assert.doesNotMatch(next, /09:50/);
  assert.match(answerMetroLocally('末班車幾點？', trip(), 'zh-TW', '10:00')!, /最後一班是表定 23:58 開，00:34 到/);
  assert.equal(answerMetroLocally('票價多少？', trip(), 'zh-TW', '10:00'), '台北車站 → 淡水 的票價：全票 NT$50、學生 NT$40。');
  assert.match(answerMetroLocally('要坐多久？', trip(), 'zh-TW', '10:00')!, /車程約 36 分。/);
  assert.match(answerMetroLocally('還有幾班？', trip(), 'zh-TW', '10:00')!, /還有 3 班/);
  assert.match(answerMetroLocally('首班車幾點？', trip(), 'zh-TW', '10:00')!, /到站看板/);

  // 跨午夜：23:59 時 23:58 已經開走，00:xx 的車還算今天
  const late = trip();
  late.trip!.departures = [{ dep: '23:58', arr: '00:34' }, { dep: '00:05', arr: '00:41' }];
  assert.match(answerMetroLocally('下一班幾點？', late, 'zh-TW', '23:59')!, /表定 00:05 開（約 6 分後）/);

  const transfer = trip();
  transfer.trip!.transfers = [{ station: '中山', walkMin: 3 }];
  assert.match(answerMetroLocally('要坐多久？', transfer, 'zh-TW', '10:00')!, /（不含候車），要在中山轉乘/);

  const untimed = trip();
  untimed.trip!.departures = [];
  untimed.trip!.untimed = true;
  untimed.trip!.headways = [{ line: '文湖線', minMin: 2, maxMin: 4 }];
  assert.match(answerMetroLocally('下一班幾點？', untimed, 'zh-TW', '10:00')!, /依現場班次。文湖線現在約 2–4 分一班/);

  const none = trip();
  none.trip!.noRoute = true;
  assert.match(answerMetroLocally('下一班幾點？', none, 'zh-TW', '10:00')!, /查不到捷運路線/);
});

test('no data on screen: asks for a station or a trip, never guesses', () => {
  assert.equal(answerMetroLocally('下一班幾點？', undefined, 'zh-TW', '10:00'), metroCopy('zh-TW').needSearch);
  assert.equal(answerMetroLocally('下一班幾點？', { system: '台北捷運', mode: 'board', alerts: [] }, 'zh-TW', '10:00'), metroCopy('zh-TW').needSearch);
  const reply = answerLocally('下一班幾點？', ctx(), NOW)!;
  assert.equal(reply.source, 'local');
  assert.deepEqual(reply.trains, []);
  assert.match(reply.text, /到站看板/);
  // 規則答不了的留給模型
  assert.equal(answerLocally('捷運可以刷悠遊卡嗎？', ctx(board()), NOW), null);
});

test('copy: metro wording replaces the TRA/THSR lines; rail copy unchanged', () => {
  assert.match(assistantCopy('zh-TW', 'metro').outside, /捷運、輕軌/);
  assert.match(assistantCopy('zh-TW', 'metro').guard, /分鐘數/);
  assert.equal(assistantCopy('zh-TW', 'metro').failed, assistantCopy('zh-TW').failed);
  assert.match(assistantCopy('zh-TW', 'train').outside, /台鐵、高鐵/);
  assert.match(assistantCopy('en', 'metro').needSearch, /arrivals board/);
});

test('prompt: metro data block, live vs scheduled, crowding is historical', () => {
  const prompt = buildSystemPrompt(ctx(board()), NOW);
  assert.match(prompt, /metro \(捷運\) tab/);
  assert.match(prompt, /淡水信義線 往 淡水 \| platform 1 \| trains: 2 min \(live\); 10:08 scheduled, 8 min \| first 06:00, last 24:00 \| usual crowding at 10:00: busy/);
  assert.match(prompt, /never live/);
  const tripPrompt = buildSystemPrompt(ctx(trip()), NOW);
  assert.match(tripPrompt, /Fares \(NT\$\): 全票 50; 學生 40/);
  assert.match(tripPrompt, /10:06-10:42 \| toward 淡水 \| in 6 min \| ride 36 min/);
  assert.doesNotMatch(tripPrompt, /09:50/);
  assert.match(buildSystemPrompt(ctx(), NOW), /No station or trip is on screen/);
});

test('grounding: times, minutes and fares must be on screen', () => {
  const c = ctx(board());
  assert.deepEqual(findUngroundedFacts('往淡水約 2 分到站，再下一班 10:08。', c, NOW), []);
  assert.deepEqual(findUngroundedFacts('往淡水約 3 分到站。', c, NOW), []); // 問答之間差一分鐘
  assert.deepEqual(findUngroundedFacts('往淡水約 15 分到站。', c, NOW), ['15 分']);
  assert.deepEqual(findUngroundedFacts('末班 23:40。', c, NOW), ['23:40']);
  assert.deepEqual(findUngroundedFacts('票價 NT$35。', c, NOW), ['NT$35']);

  const t = ctx(trip());
  assert.deepEqual(findUngroundedFacts('車程約 36 分鐘，全票 50 元，10:06 開。', t, NOW), []);
  assert.deepEqual(findUngroundedFacts('約 6 分後有車。', t, NOW), []);
  assert.deepEqual(findUngroundedFacts('車程約 25 分鐘。', t, NOW), ['25 分鐘']);
  assert.deepEqual(findUngroundedFacts('票價 NT$45。', t, NOW), ['NT$45']);
  // 使用者自己說的分鐘數可以複述
  assert.deepEqual(findUngroundedFacts('有，20 分內就有車。', t, NOW, '20 分鐘內有車嗎？'), []);

  // 沒有資料時什麼數字都不行
  assert.deepEqual(findUngroundedFacts('約 5 分到站。', ctx(), NOW), ['5 分']);
});

test('model replies: grounded text passes without train cards; invented numbers are blocked', () => {
  const c = ctx(trip());
  const ok = interpretModelReply('{"scope":"rail","text":"10:06 那班約 6 分後開，車程 36 分。","trains":["115"]}', c, NOW);
  assert.equal(ok.source, 'model');
  assert.deepEqual(ok.trains, []);
  const bad = interpretModelReply('{"scope":"rail","text":"下一班 10:03 開，約 3 分後。","trains":[]}', c, NOW);
  assert.equal(bad.source, 'guard');
  assert.equal(bad.text, assistantCopy('zh-TW', 'metro').guard);
  assert.equal(interpretModelReply('{"scope":"outside"}', c, NOW).text, assistantCopy('zh-TW', 'metro').outside);
});

test('http: metro context goes through the same gate; local answer without a model', async () => {
  resetAssistantRateLimitForTests();
  const claims = mintClaims(NOW.getTime());
  const base = {
    method: 'POST',
    origin: 'https://taiwanrail.vercel.app',
    requestHost: 'taiwanrail.vercel.app',
    authorization: '',
    cookieHeader: `${GATE_COOKIE_NAME}=${claims.jti}`,
    ticketHeader: signGateTicket(claims, SECRET),
    clientKey: 'k-metro',
  };
  let called = false;
  const res = await runRailAssistantHttp(
    { ...base, body: { message: '票價多少？', context: { lang: 'zh-TW', transport: 'metro', metro: trip() } } },
    { gateSecret: SECRET, now: NOW, callModel: async () => { called = true; return '{}'; } },
  );
  assert.equal(res.status, 200);
  assert.equal(called, false);
  assert.equal((res.body as any).reply.text, '台北車站 → 淡水 的票價：全票 NT$50、學生 NT$40。');

  const noKey = await runRailAssistantHttp(
    { ...base, body: { message: '捷運可以刷悠遊卡嗎？', context: { lang: 'zh-TW', transport: 'metro', metro: trip() } } },
    { gateSecret: SECRET, now: NOW },
  );
  assert.equal((noKey.body as any).reply.text, assistantCopy('zh-TW', 'metro').unavailable);

  const denied = await runRailAssistantHttp(
    { ...base, ticketHeader: '', body: { message: '票價多少？', context: { lang: 'zh-TW', transport: 'metro', metro: trip() } } },
    { gateSecret: SECRET, now: NOW },
  );
  assert.equal(denied.status, 401);
});
