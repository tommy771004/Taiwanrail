/**
 * RailAssistant — 「AI 乘車助理」對話面板（台鐵／高鐵／捷運／公車／規劃分頁）。
 *
 * 由 App 延後載入：第一次按下啟動鈕才下載這個 chunk，之後保持掛載（關閉只是隱藏），
 * 對話才不會因為關掉面板而消失。context 由 App 的 getContext() 在每次發問時組，
 * 所以回答依據的永遠是發問當下畫面上的查詢結果（含背景更新的誤點與座位）。
 *
 * 回答提到的車次，用 context 裡的真實資料畫成小卡（時間、車種不取自模型的文字）。
 * 捷運分頁沒有車次，不畫小卡；看的是畫面上的到站看板或站到站結果（`context.metro`）。
 * 規劃分頁也不畫小卡；看的是這次規劃到的路線（`context.plan`）。
 * 公車分頁也不畫小卡；看的是畫面上的站牌、路線、常用或附近站位（`context.bus`）。
 * 單車分頁也不畫小卡；看的是畫面上的 YouBike 站點（`context.bike`）。
 * 每個分頁都帶著其他分頁稍早的畫面（`context.others`，assistantViews.ts），所以開場白會提一句
 * 「也可以問剛才在捷運查到的」。
 * 「離我最近的站」「我在哪」：先在對話裡問要不要用目前位置，使用者按了才定位（權限已是 granted
 * 就直接定位），最近的站在瀏覽器裡算（assistantNearby.ts），送出去的只有站名和距離（`context.nearby`）。
 * 拒絕、不能定位、定位失敗、問天氣，都在這裡用固定的話回答，不送伺服器、不算次數。
 * 字串走 i18next：`assistant` namespace 在這個 chunk 載入時註冊，不進 entry bundle。
 * 規則與回答邊界見 src/lib/railAssistant.ts。
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ArrowUp, LocateFixed, MessageCircleMore, Search, Trash2, X } from 'lucide-react';
import i18n from '../i18n';
import { askRailAssistant, type AssistantQuota } from '../lib/railAssistantClient';
import { MAX_MESSAGE_CHARS, durationMinutes, nearbyAnsweredByTabs, type AssistantContext, type AssistantReply, type AssistantTrain, type AssistantTransport } from '../lib/railAssistant';
import { metroHasData } from '../lib/metroAssistant';
import { findRoute, lookupRoute, sameAsScreen, type AssistantRoute } from '../lib/assistantRouteLookup';
import { planHasData } from '../lib/planAssistant';
import { busHasData, type BusAssistantView } from '../lib/busAssistant';
import { bikeHasData } from '../lib/bikeAssistant';
import {
  NEARBY_MAX_AGE_MIN,
  detectLocationIntent,
  locateFailureReply,
  weatherReply,
  type LocateFailure,
  type NearbyData,
  type NearbyKind,
} from '../lib/assistantLocation';
import { findNearby, locateForAssistant, locationAlreadyAllowed, locationBlocked, type AssistantFix } from '../lib/assistantNearby';

const NS = 'assistant';

const BUNDLES = {
  'zh-TW': {
    title: 'AI 乘車助理',
    subtitle: '用你這次的查詢結果回答',
    close: '關閉',
    clear: '清除對話',
    placeholder: '問問你查到的班次…',
    inputLabel: '輸入問題',
    charsLeft: '還能打 {{n}} 字',
    charsFull: '最多 {{max}} 字',
    send: '送出',
    you: '你',
    bot: '助理',
    thinking: '正在看你的查詢結果…',
    greeting: '嗨，我可以根據你這次查到的時刻回答問題，例如下一班、哪班最快或最便宜。',
    greetingNoSearch: '嗨，問我時講出起訖站就好，例如「台北到台中下一班幾點？」，我會直接查時刻表；也可以先在上方搜尋再來問我。',
    suggestionsLabel: '可以這樣問我',
    remainingShort: '今天剩 {{n}} 次',
    exhaustedShort: '今天已用完',
    suggestions: { next: '下一班是幾點？', fastest: '哪一班最快？', cheapest: '最便宜的是哪班？', last: '末班車幾點？', howTo: '自強號和區間車差在哪？', routeTra: '台北到台中下一班幾點？', routeHsr: '台北到左營最快的是哪班？' },
    applyRoute: '帶入查詢',
    applyRouteLabel: '把 {{origin}} → {{destination}} 帶入查詢',
    disclaimer: 'AI 回答可能出錯，時刻與票價以班次列表和台鐵、高鐵公告為準。',
    remaining: '今天還能問 {{n}} 次（每天 {{limit}} 次）',
    exhausted: '今天的 {{limit}} 次已用完，明天再來問。',
    metro: {
      subtitle: '用畫面上的捷運資料回答',
      placeholder: '問問下一班、末班或票價…',
      thinking: '正在看畫面上的捷運資料…',
      greetingBoard: '嗨，我可以根據到站看板回答問題，例如下一班幾分到、首班和末班車幾點。',
      greetingTrip: '嗨，我可以根據你查的站到站結果回答問題，例如下一班、票價和要坐多久。',
      greetingNoSearch: '嗨，我可以用畫面上的捷運資料回答問題。先在上方選一個車站，或用「站到站」查起訖站，再來問我。',
      suggestions: { next: '下一班幾分到？', first: '首班車幾點？', last: '末班車幾點？', fare: '票價多少？', duration: '要坐多久？', howTo: '捷運可以刷悠遊卡嗎？' },
      disclaimer: 'AI 回答可能出錯，班次與票價以畫面上的資料和營運公司公告為準。擁擠度是歷史資料，不是即時。',
    },
    plan: {
      subtitle: '用你規劃到的路線回答',
      placeholder: '問問哪條最快、什麼時候出發…',
      thinking: '正在看你規劃到的路線…',
      greetingRoutes: '嗨，我可以根據你這次規劃到的路線回答問題，例如哪條最快、最便宜、什麼時候要出發。',
      greetingNoRoutes: '這次規劃沒有找到路線，所以我沒有時間或票價可以參考。可以換個起訖點再規劃一次，或問我怎麼搭車。',
      greetingNoSearch: '嗨，我可以用你規劃到的路線回答問題。先在上方選好起點和終點並按「規劃路線」，再來問我。',
      suggestions: { fastest: '哪條最快？', cheapest: '最便宜的是哪條？', leave: '什麼時候要出發？', transfers: '轉乘最少的是哪條？', howTo: '單車接駁是什麼意思？' },
      disclaimer: 'AI 回答可能出錯，時間與票價以畫面上的路線和營運公司公告為準。票價只算搭車，不含計程車與單車的費用。',
    },
    bus: {
      subtitle: '用畫面上的公車到站資料回答',
      placeholder: '問問某路公車還要多久…',
      thinking: '正在看畫面上的到站時間…',
      greetingStop: '嗨，我可以根據這個站牌的到站時間回答問題，例如某路公車還要多久、哪班最快來。',
      greetingRoute: '嗨，我可以根據這條路線每一站的到站時間回答問題，例如某一站還要多久。',
      greetingFavs: '嗨，我可以根據你的常用回答問題，例如哪班最快來。',
      greetingNearby: '嗨，我可以告訴你附近站牌有哪些公車。點一個站牌看到到站時間後，就能問我還要多久。',
      greetingNoSearch: '嗨，我可以用畫面上的公車到站時間回答問題。先點一個站牌或一條路線，再來問我。',
      suggestions: { soonest: '哪班最快來？', which: '這站有哪些公車？', nearby: '附近有哪些公車？', route: '{{route}} 還要多久？', stop: '{{stop}} 還要多久？', last: '還有公車嗎？', fare: '公車票價多少？', howTo: '公車怎麼刷卡？' },
      disclaimer: 'AI 回答可能出錯，到站時間以畫面上的資料和站牌公告為準。到站分鐘是預估，不是保證。',
    },
    bike: {
      subtitle: '用畫面上的 YouBike 站點回答',
      placeholder: '問問哪裡借得到車…',
      thinking: '正在看畫面上的站點…',
      greeting: '嗨，我可以根據畫面上的 YouBike 站點回答問題，例如最近哪裡借得到車、哪裡可以還車、有沒有電輔車。',
      greetingNoSearch: '嗨，我可以用畫面上的 YouBike 站點回答問題。先按定位或搜尋站名，看到站點後再來問我。',
      suggestions: { rent: '最近哪裡借得到車？', return: '哪裡可以還車？', ebike: '附近有電輔車嗎？', dock: '{{dock}} 還有幾台？', fare: 'YouBike 怎麼收費？', howTo: 'YouBike 怎麼借車？' },
      disclaimer: 'AI 回答可能出錯，車數以畫面上的讀數和現場為準。車數會一直變，不是保證。',
    },
    othersHint: '也可以問你剛才在{{tabs}}分頁查到的。',
    tabNames: { train: '台鐵', hsr: '高鐵', metro: '捷運', plan: '規劃', bus: '公車', bike: '單車' },
    tabJoin: '、',
    trainNo: '{{no}} 次',
    returnLeg: '回程',
    duration: '{{h}}時{{m}}分',
    durationMin: '{{m}} 分',
    delay: '誤點 {{m}} 分',
    onTime: '準點',
    locate: {
      ask: '要找離你最近的站，我需要用一次你目前的位置。位置只在你的瀏覽器裡用來找最近的站，座標不會傳給 AI 模型，也不會存起來。',
      use: '使用我目前的位置',
      decline: '不用了',
      locating: '正在取得你的位置…',
    },
    errors: {
      rate_limited: '問得有點快，請等一分鐘再問。',
      unauthorized: '連線驗證過期了，請重新整理頁面再試。',
      network: '網路好像不太穩，請稍後再試。',
      server: '助理暫時沒有回應，請稍後再試。',
    },
  },
  en: {
    title: 'AI riding assistant',
    subtitle: 'Answers from your current search',
    close: 'Close',
    clear: 'Clear chat',
    placeholder: 'Ask about the trains you found…',
    inputLabel: 'Your question',
    charsLeft: '{{n}} characters left',
    charsFull: '{{max}} characters at most',
    send: 'Send',
    you: 'You',
    bot: 'Assistant',
    thinking: 'Reading your search results…',
    greeting: 'Hi! I can answer from the times you just looked up, such as the next, fastest or cheapest train.',
    greetingNoSearch: 'Hi! Name both stations when you ask, like "Next train from Taipei to Taichung?", and I will look up the timetable. You can also search above first.',
    suggestionsLabel: 'Try asking',
    remainingShort: '{{n}} left today',
    exhaustedShort: 'None left today',
    suggestions: { next: 'When is the next train?', fastest: 'Which train is fastest?', cheapest: 'Which train is cheapest?', last: 'When is the last train?', howTo: 'How is a Tze-Chiang different from a Local train?', routeTra: 'Next train from Taipei to Taichung?', routeHsr: 'Fastest train from Taipei to Zuoying?' },
    applyRoute: 'Show in search',
    applyRouteLabel: 'Show {{origin}} → {{destination}} in the search',
    disclaimer: 'AI can make mistakes. Check times and fares against the train list and official TRA/THSR notices.',
    remaining: '{{n}} of {{limit}} questions left today',
    exhausted: "You've used today's {{limit}} questions. Come back tomorrow.",
    metro: {
      subtitle: 'Answers from the metro data on screen',
      placeholder: 'Ask about the next or last train, or the fare…',
      thinking: 'Reading the metro data on screen…',
      greetingBoard: 'Hi! I can answer from the arrivals board, such as when the next train comes and the first and last trains.',
      greetingTrip: 'Hi! I can answer from your station-to-station result, such as the next train, the fare and the ride time.',
      greetingNoSearch: 'Hi! I answer from the metro data on screen. Pick a station above, or search Station to station, then ask me.',
      suggestions: { next: 'When is the next train?', first: 'When is the first train?', last: 'When is the last train?', fare: 'How much is the fare?', duration: 'How long is the ride?', howTo: 'Can I pay with an EasyCard?' },
      disclaimer: 'AI can make mistakes. Check trains and fares against the data on screen and operator notices. Crowding is historical, not live.',
    },
    plan: {
      subtitle: 'Answers from the routes you planned',
      placeholder: 'Ask which route is fastest or when to leave…',
      thinking: 'Reading your planned routes…',
      greetingRoutes: 'Hi! I can answer from the routes you planned, such as which is fastest or cheapest and when to leave.',
      greetingNoRoutes: "This search found no routes, so I have no times or fares to go on. Try other places, or ask me how to get around.",
      greetingNoSearch: 'Hi! I answer from the routes you plan. Choose a start and an end above and tap Plan route, then ask me.',
      suggestions: { fastest: 'Which route is fastest?', cheapest: 'Which route is cheapest?', leave: 'When should I leave?', transfers: 'Which has the fewest transfers?', howTo: 'What does Bike + transit mean?' },
      disclaimer: 'AI can make mistakes. Check times and fares against the routes on screen and operator notices. Fares cover the rides only, not taxis or bikes.',
    },
    bus: {
      subtitle: 'Answers from the bus arrivals on screen',
      placeholder: 'Ask when a bus is coming…',
      thinking: 'Reading the arrival times on screen…',
      greetingStop: 'Hi! I can answer from this stop\'s arrival times, such as how long until a bus comes or which comes first.',
      greetingRoute: 'Hi! I can answer from this route\'s arrival times, such as how long until it reaches a stop.',
      greetingFavs: 'Hi! I can answer from your saved stops, such as which bus comes first.',
      greetingNearby: 'Hi! I can tell you which buses stop nearby. Tap a stop to see its arrival times, then ask me how long.',
      greetingNoSearch: 'Hi! I answer from the bus arrival times on screen. Open a stop or a route first, then ask me.',
      suggestions: { soonest: 'Which bus comes first?', which: 'Which buses stop here?', nearby: 'Which buses are nearby?', route: 'How long until the {{route}}?', stop: 'How long until it reaches {{stop}}?', last: 'Are buses still running?', fare: 'How much is the bus fare?', howTo: 'How do I pay on the bus?' },
      disclaimer: 'AI can make mistakes. Check arrival times against the data on screen and the stop sign. Arrival minutes are estimates, not a promise.',
    },
    bike: {
      subtitle: 'Answers from the YouBike docks on screen',
      placeholder: 'Ask where to rent a bike…',
      thinking: 'Reading the docks on screen…',
      greeting: 'Hi! I can answer from the YouBike docks on screen, such as where to rent or return a bike nearby, or whether there are e-bikes.',
      greetingNoSearch: 'Hi! I answer from the YouBike docks on screen. Tap locate or search for a dock first, then ask me.',
      suggestions: { rent: 'Where can I rent a bike nearby?', return: 'Where can I return a bike?', ebike: 'Are there e-bikes nearby?', dock: 'How many bikes at {{dock}}?', fare: 'How much does YouBike cost?', howTo: 'How do I rent a YouBike?' },
      disclaimer: 'AI can make mistakes. Check counts against the readings on screen and at the dock. Counts change all the time and are not a promise.',
    },
    othersHint: 'You can also ask about what you looked up on the {{tabs}} tab earlier.',
    tabNames: { train: 'TRA', hsr: 'THSR', metro: 'metro', plan: 'trip planner', bus: 'bus', bike: 'bike' },
    tabJoin: ', ',
    trainNo: 'Train {{no}}',
    returnLeg: 'Return',
    duration: '{{h}} h {{m}} min',
    durationMin: '{{m}} min',
    delay: '{{m}} min late',
    onTime: 'On time',
    locate: {
      ask: "To find the station nearest you, I need your current location once. It's only used in your browser to find the nearest stations; the coordinates are not sent to the AI model or saved.",
      use: 'Use my location',
      decline: 'No thanks',
      locating: 'Getting your location…',
    },
    errors: {
      rate_limited: "You're asking quickly. Please wait a minute and try again.",
      unauthorized: 'The connection check expired. Reload the page and try again.',
      network: 'The network seems unstable. Please try again shortly.',
      server: "The assistant isn't responding right now. Please try again shortly.",
    },
  },
} as const;

for (const lang of Object.keys(BUNDLES) as Array<keyof typeof BUNDLES>) {
  if (!i18n.hasResourceBundle(lang, NS)) i18n.addResourceBundle(lang, NS, BUNDLES[lang]);
}

/** 問位置的那一則：使用者按「使用我目前的位置」或「不用了」之前顯示兩個按鈕 */
interface LocatePrompt {
  question: string;
  kinds: NearbyKind[];
  /** 發問當下的對話（不含這個問題） */
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  state: 'ask' | 'busy' | 'done';
}

type ChatEntry =
  | { id: number; role: 'user'; text: string }
  | { id: number; role: 'assistant'; text: string; trains: Array<{ leg: 'outbound' | 'return'; train: AssistantTrain }>; error?: boolean; locate?: LocatePrompt; route?: AssistantRoute };

/**
 * 各分頁的配色（DESIGN.md：台鐵藍、高鐵與單車橘、捷運青、公車紫、規劃綠）。
 * 白字底色用 600～800 的深色段，小字也達 WCAG AA 4.5:1；class 寫成完整字串，Tailwind 才掃得到。
 */
const ACCENTS = {
  blue: {
    solid: 'bg-gradient-to-br from-blue-600 to-blue-700 text-white shadow-sm shadow-blue-700/25 hover:from-blue-700 hover:to-blue-800 focus-visible:ring-blue-500',
    chip: 'border-blue-200/80 bg-blue-50/70 text-blue-800 hover:border-blue-300 hover:bg-blue-100/80 dark:border-blue-400/25 dark:bg-blue-400/10 dark:text-blue-200 dark:hover:bg-blue-400/15',
    wash: 'from-blue-50 dark:from-blue-500/10',
    focus: 'focus-within:border-blue-400 focus-within:ring-blue-500/15 dark:focus-within:border-blue-400/60',
    dot: 'bg-blue-500 dark:bg-blue-300',
    rail: 'bg-blue-600 dark:bg-blue-400',
  },
  orange: {
    solid: 'bg-gradient-to-br from-orange-700 to-orange-800 text-white shadow-sm shadow-orange-700/25 hover:from-orange-800 hover:to-orange-900 focus-visible:ring-orange-500',
    chip: 'border-orange-200/80 bg-orange-50/70 text-orange-800 hover:border-orange-300 hover:bg-orange-100/80 dark:border-orange-400/25 dark:bg-orange-400/10 dark:text-orange-200 dark:hover:bg-orange-400/15',
    wash: 'from-orange-50 dark:from-orange-500/10',
    focus: 'focus-within:border-orange-400 focus-within:ring-orange-500/15 dark:focus-within:border-orange-400/60',
    dot: 'bg-orange-500 dark:bg-orange-300',
    rail: 'bg-orange-600 dark:bg-orange-400',
  },
  cyan: {
    solid: 'bg-gradient-to-br from-cyan-700 to-cyan-800 text-white shadow-sm shadow-cyan-700/25 hover:from-cyan-800 hover:to-cyan-900 focus-visible:ring-cyan-500',
    chip: 'border-cyan-200/80 bg-cyan-50/70 text-cyan-800 hover:border-cyan-300 hover:bg-cyan-100/80 dark:border-cyan-400/25 dark:bg-cyan-400/10 dark:text-cyan-200 dark:hover:bg-cyan-400/15',
    wash: 'from-cyan-50 dark:from-cyan-500/10',
    focus: 'focus-within:border-cyan-400 focus-within:ring-cyan-500/15 dark:focus-within:border-cyan-400/60',
    dot: 'bg-cyan-500 dark:bg-cyan-300',
    rail: 'bg-cyan-600 dark:bg-cyan-400',
  },
  emerald: {
    solid: 'bg-gradient-to-br from-emerald-700 to-emerald-800 text-white shadow-sm shadow-emerald-700/25 hover:from-emerald-800 hover:to-emerald-900 focus-visible:ring-emerald-500',
    chip: 'border-emerald-200/80 bg-emerald-50/70 text-emerald-800 hover:border-emerald-300 hover:bg-emerald-100/80 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-200 dark:hover:bg-emerald-400/15',
    wash: 'from-emerald-50 dark:from-emerald-500/10',
    focus: 'focus-within:border-emerald-400 focus-within:ring-emerald-500/15 dark:focus-within:border-emerald-400/60',
    dot: 'bg-emerald-500 dark:bg-emerald-300',
    rail: 'bg-emerald-600 dark:bg-emerald-400',
  },
  violet: {
    solid: 'bg-gradient-to-br from-violet-600 to-violet-700 text-white shadow-sm shadow-violet-700/25 hover:from-violet-700 hover:to-violet-800 focus-visible:ring-violet-500',
    chip: 'border-violet-200/80 bg-violet-50/70 text-violet-800 hover:border-violet-300 hover:bg-violet-100/80 dark:border-violet-400/25 dark:bg-violet-400/10 dark:text-violet-200 dark:hover:bg-violet-400/15',
    wash: 'from-violet-50 dark:from-violet-500/10',
    focus: 'focus-within:border-violet-400 focus-within:ring-violet-500/15 dark:focus-within:border-violet-400/60',
    dot: 'bg-violet-500 dark:bg-violet-300',
    rail: 'bg-violet-600 dark:bg-violet-400',
  },
} as const;
type Accent = (typeof ACCENTS)[keyof typeof ACCENTS];

const ICON_BUTTON = 'w-9 h-9 shrink-0 rounded-full grid place-items-center text-slate-500 transition-colors hover:bg-slate-900/5 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400';

/** 輸入框最多長到幾行 */
/** 收起動畫 240ms；animationend 沒來時多等一點再拿掉 */
const CLOSE_FALLBACK_MS = 400;
const INPUT_MAX_LINES = 3;
/** 剩幾個字時開始顯示還能打幾字 */
const CHARS_HINT_AT = 10;

/** 定位結果拿來重算其他種站的時間（分鐘）；只在記憶體裡 */
const FIX_REUSE_MIN = 2;

interface Props {
  open: boolean;
  /** 啟動鈕的位置：面板從這裡彈開、收回這裡；拿不到就從左下角 */
  getOrigin?: () => DOMRect | null;
  /** 台鐵／高鐵：把助理自己查的路線帶入上方的查詢（按「帶入查詢」） */
  onApplyRoute?: (route: AssistantRoute) => void;
  onClose: () => void;
  getContext: () => AssistantContext;
  transport: AssistantTransport;
}

/** 捷運分頁現在顯示的是看板、站到站結果，還是什麼都還沒有 */
type MetroView = 'board' | 'trip' | null;

function metroViewOf(context: AssistantContext): MetroView {
  if (!metroHasData(context.metro)) return null;
  return context.metro!.mode === 'od' ? 'trip' : 'board';
}

/** 規劃分頁現在有路線、查過但沒有路線，還是還沒規劃 */
type PlanView = 'routes' | 'none' | null;

function planViewOf(context: AssistantContext): PlanView {
  if (!planHasData(context.plan)) return null;
  return context.plan!.routes.length ? 'routes' : 'none';
}

/** 公車分頁畫面上是哪一頁，以及建議問題要用的一條路線、一個站名 */
type BusInfo = { view: BusAssistantView; route?: string; stop?: string } | null;

function busInfoOf(context: AssistantContext): BusInfo {
  const bus = context.bus;
  if (!bus || !busHasData(bus)) return null;
  if (bus.view === 'stop') {
    const rows = bus.stop!.sides.flatMap((s) => s.rows);
    const coming = rows.find((r) => r.eta.kind === 'minutes' || r.eta.kind === 'arriving');
    return { view: 'stop', route: (coming ?? rows[0])?.route };
  }
  if (bus.view === 'route') {
    const stop = bus.route!.stops.find((s) => s.focus)?.name;
    return { view: 'route', stop };
  }
  return { view: bus.view };
}

/** 單車分頁有沒有站點，以及建議問題要用的一個站名（點開的那站，或最近的那站） */
type BikeInfo = { dock?: string } | null;

function bikeInfoOf(context: AssistantContext): BikeInfo {
  const bike = context.bike;
  if (!bike || !bikeHasData(bike)) return null;
  const dock = bike.docks.find((d) => d.selected) ?? bike.docks[0] ?? bike.favs[0];
  return { dock: dock?.name };
}

let nextId = 1;

export default function RailAssistant({ open, onClose, getContext, transport, getOrigin, onApplyRoute }: Props) {
  const { t } = useTranslation(NS);
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [hasSearch, setHasSearch] = useState(false);
  const [metroView, setMetroView] = useState<MetroView>(null);
  const [planView, setPlanView] = useState<PlanView>(null);
  const [busInfo, setBusInfo] = useState<BusInfo>(null);
  const [bikeInfo, setBikeInfo] = useState<BikeInfo>(null);
  const [otherTabs, setOtherTabs] = useState<AssistantTransport[]>([]);
  const [quota, setQuota] = useState<AssistantQuota | null>(null);
  // open 變 false 時先留在畫面上播收起動畫，播完才拿掉
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  const closing = shown && !open;
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** 這次對話的最近站結果（站名與距離），追問時一起送；只在記憶體裡 */
  const nearbyRef = useRef<NearbyData | null>(null);
  /** 剛取得的位置，短時間內問別種站時重算用；只在記憶體裡，清除對話就丟掉 */
  const fixRef = useRef<AssistantFix | null>(null);
  /**
   * 上一題助理自己查的路線，追問「那最後一班呢」時沿用；screen 是那時畫面上的查詢，
   * 畫面換了查詢就不再沿用（改用畫面的）。只在記憶體裡，清除對話就丟掉。
   */
  const routeRef = useRef<{ route: AssistantRoute; screen: string } | null>(null);
  /** 清除對話時加一，查到一半的結果就不會掉進新的對話 */
  const generationRef = useRef(0);

  const exhausted = quota !== null && quota.remaining <= 0;
  const isMetro = transport === 'metro';
  const isPlan = transport === 'plan';
  const isBus = transport === 'bus';
  const isBike = transport === 'bike';
  /** 捷運、規劃、公車、單車分頁有幾句換成自己的說法 */
  const tx = (key: 'subtitle' | 'placeholder' | 'thinking' | 'disclaimer') =>
    (isMetro ? t(`metro.${key}`) : isPlan ? t(`plan.${key}`) : isBus ? t(`bus.${key}`) : isBike ? t(`bike.${key}`) : t(key));
  const noteContext = (context: AssistantContext) => {
    setOtherTabs((context.others ?? []).map((o) => o.context.transport));
    if (isBike) {
      const info = bikeInfoOf(context);
      setBikeInfo(info);
      setHasSearch(info !== null);
    } else if (isBus) {
      const info = busInfoOf(context);
      setBusInfo(info);
      setHasSearch(info !== null);
    } else if (isPlan) {
      const view = planViewOf(context);
      setPlanView(view);
      setHasSearch(view !== null);
    } else if (isMetro) {
      const view = metroViewOf(context);
      setMetroView(view);
      setHasSearch(view !== null);
    } else {
      setHasSearch(Boolean(context.search));
    }
  };

  const accent = ACCENTS[isBike || transport === 'hsr' ? 'orange' : isBus ? 'violet' : isPlan ? 'emerald' : isMetro ? 'cyan' : 'blue'];

  useEffect(() => {
    if (!open) return;
    noteContext(getContext());
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 50);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      window.clearTimeout(focusTimer);
    };
  }, [open, onClose, getContext]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [entries, busy]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // 輸入框隨字數長高：一行起，最多 INPUT_MAX_LINES 行，再多就在框內捲動。
  // 用行高算上限，放大文字時一樣是三行；不靠 field-sizing（Safari、Firefox 還不支援）。
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const style = window.getComputedStyle(el);
    const line = parseFloat(style.lineHeight) || 20;
    const max = line * INPUT_MAX_LINES + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    el.style.height = 'auto';
    const next = Math.min(el.scrollHeight, max);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > max + 1 ? 'auto' : 'hidden';
  }, [input, open]);

  const freshNearby = (): NearbyData | null => {
    const n = nearbyRef.current;
    if (n && Date.now() - Date.parse(n.at) < (NEARBY_MAX_AGE_MIN - 1) * 60_000) return n;
    nearbyRef.current = null;
    return null;
  };
  const freshFix = (): AssistantFix | null => {
    const f = fixRef.current;
    if (f && Date.now() - f.at.getTime() < FIX_REUSE_MIN * 60_000) return f;
    fixRef.current = null;
    return null;
  };
  const sayLocal = (text: string) =>
    setEntries((prev) => [...prev, { id: nextId++, role: 'assistant', text, trains: [] }]);
  const setLocateState = (id: number, state: LocatePrompt['state']) =>
    setEntries((prev) => prev.map((e) => (e.id === id && e.role === 'assistant' && e.locate ? { ...e, locate: { ...e.locate, state } } : e)));

  const ask = async (question: string) => {
    const text = question.trim();
    if (!text || busy || exhausted) return;
    const context = getContext();
    noteContext(context);
    const history = entries
      .filter((e) => !(e.role === 'assistant' && (e.error || e.locate)))
      .slice(-8)
      .map((e) => ({ role: e.role, content: e.text }));
    setEntries((prev) => [...prev, { id: nextId++, role: 'user', text }]);
    setInput('');

    // 問位置、問天氣：先在這裡處理（天氣不要位置；要位置先問使用者）
    const intent = detectLocationIntent(text, transport);
    if (intent && !nearbyAnsweredByTabs(intent, context)) {
      if (intent.type === 'weather') { sayLocal(weatherReply(context.lang)); return; }
      const known = freshNearby();
      if (known && intent.kinds.every((k) => known.searched.includes(k) && !known.failed.includes(k))) {
        await send(text, history, { ...context, nearby: known });
        return;
      }
      const blocked = await locationBlocked();
      if (blocked) { sayLocal(locateFailureReply(blocked, context.lang)); return; }
      const fix = freshFix();
      if (fix) { await answerNearby(text, history, intent.kinds, fix); return; }
      const prompt: LocatePrompt = { question: text, kinds: intent.kinds, history, state: 'ask' };
      if (await locationAlreadyAllowed()) {
        await locateAndAnswer(prompt);
        return;
      }
      setEntries((prev) => [...prev, { id: nextId++, role: 'assistant', text: t('locate.ask'), trains: [], locate: prompt }]);
      return;
    }

    const nearby = freshNearby();
    const withNearby = (ctx: AssistantContext) => (nearby ? { ...ctx, nearby } : ctx);
    if (transport === 'train' || transport === 'hsr') {
      const generation = generationRef.current;
      const looked = await routeContext(text, context, transport);
      if (generation !== generationRef.current) return;
      if (looked) { await send(text, history, withNearby(looked.context), looked.route); return; }
    }
    await send(text, history, withNearby(context));
  };

  /** 問題講了起訖站（或接著上一題自己查的路線）：讀靜態時刻表，換掉畫面的查詢結果 */
  const routeContext = async (text: string, context: AssistantContext, current: 'train' | 'hsr') => {
    const screen = context.search ? `${context.transport}|${context.search.origin}|${context.search.destination}|${context.search.date}|${context.search.tripType}` : '';
    const previous = routeRef.current && routeRef.current.screen === screen ? routeRef.current.route : null;
    setBusy(true);
    try {
      const route = await findRoute(text, current, previous, context.lang);
      if (!route) return null;
      if (sameAsScreen(route, context)) { routeRef.current = null; return null; }
      const looked = await lookupRoute(route, context);
      if (!looked) return null;
      routeRef.current = { route, screen };
      return { route, context: looked };
    } catch {
      return null;
    }
  };

  /** 使用者按了「使用我目前的位置」（或權限本來就允許）：定位、算最近的站、再問 */
  const locateAndAnswer = async (prompt: LocatePrompt, entryId?: number) => {
    if (busy) return;
    if (entryId !== undefined) setLocateState(entryId, 'busy');
    setBusy(true);
    const result = await locateForAssistant();
    if (entryId !== undefined) setLocateState(entryId, 'done');
    if (!result.ok) {
      setBusy(false);
      sayLocal(locateFailureReply(result.reason, getContext().lang));
      return;
    }
    fixRef.current = result.fix;
    await answerNearby(prompt.question, prompt.history, prompt.kinds, result.fix);
  };

  const declineLocate = (entryId: number) => {
    setLocateState(entryId, 'done');
    sayLocal(locateFailureReply('declined' satisfies LocateFailure, getContext().lang));
  };

  const answerNearby = async (question: string, history: LocatePrompt['history'], kinds: NearbyKind[], fix: AssistantFix) => {
    setBusy(true);
    const context = getContext();
    // 同一個位置之前算過的種類一起留著，追問「那捷運呢」不用再定位
    const prev = nearbyRef.current && nearbyRef.current.at === fix.at.toISOString() ? nearbyRef.current.searched : [];
    const nearby = await findNearby(fix, [...kinds, ...prev.filter((k) => !kinds.includes(k))], context.lang === 'zh-TW');
    nearbyRef.current = nearby;
    await send(question, history, { ...context, nearby });
  };

  const send = async (text: string, history: Array<{ role: 'user' | 'assistant'; content: string }>, context: AssistantContext, route?: AssistantRoute) => {
    setBusy(true);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const result = await askRailAssistant(text, history, context, controller.signal);
    if (controller.signal.aborted) return;
    setBusy(false);
    if (!result.ok) {
      if (result.reason === 'daily_limit') {
        setQuota(result.quota);
        setEntries((prev) => [...prev, { id: nextId++, role: 'assistant', text: result.reply.text, trains: [], error: true }]);
        return;
      }
      setEntries((prev) => [...prev, { id: nextId++, role: 'assistant', text: t(`errors.${result.reason}`), trains: [], error: true }]);
      return;
    }
    if (result.quota) setQuota(result.quota);
    // 只有回答在講這段路時才給「帶入查詢」（被擋下、問題不在範圍內就不給）
    const showRoute = route && result.reply.scope === 'rail' && result.reply.source !== 'guard';
    setEntries((prev) => [...prev, { id: nextId++, role: 'assistant', text: result.reply.text, trains: resolveTrains(result.reply, context), ...(showRoute && { route }) }]);
  };

  const clear = () => {
    abortRef.current?.abort();
    setBusy(false);
    setEntries([]);
    nearbyRef.current = null;
    fixRef.current = null;
    routeRef.current = null;
    generationRef.current += 1;
    inputRef.current?.focus();
  };

  // 收起動畫萬一沒觸發 animationend（分頁在背景等），時間到也拿掉
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => setShown(false), CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [closing]);

  // 縮放的中心放在啟動鈕上，看起來像從按鈕長出來（offsetLeft/Top 不受 transform 影響）
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const from = getOrigin?.();
    if (!from) { panel.style.transformOrigin = ''; return; }
    const x = from.left + from.width / 2 - panel.offsetLeft;
    const y = from.top + from.height / 2 - panel.offsetTop;
    panel.style.transformOrigin = `${Math.round(x)}px ${Math.round(y)}px`;
  }, [open, shown, getOrigin]);

  if (typeof document === 'undefined' || !shown) return null;

  const busSuggestionKeys = (): string[] => {
    switch (busInfo?.view) {
      case 'stop': return busInfo.route ? ['route', 'soonest', 'which', 'last'] : ['soonest', 'which', 'last'];
      case 'route': return busInfo.stop ? ['stop', 'last', 'fare'] : ['last', 'fare', 'howTo'];
      case 'favs': return ['soonest', 'which', 'last'];
      case 'nearby': return ['nearby', 'fare', 'howTo'];
      default: return ['howTo', 'fare'];
    }
  };
  const bikeSuggestionKeys = (): string[] => {
    if (!bikeInfo) return ['howTo', 'fare'];
    return bikeInfo.dock ? ['rent', 'return', 'dock', 'ebike'] : ['rent', 'return', 'ebike'];
  };
  const suggestions: Array<{ key: string; text: string }> = isBike
    ? bikeSuggestionKeys().map((key) => ({ key, text: t(`bike.suggestions.${key}`, { dock: bikeInfo?.dock ?? '' }) }))
    : isBus
    ? busSuggestionKeys().map((key) => ({ key, text: t(`bus.suggestions.${key}`, { route: busInfo?.route ?? '', stop: busInfo?.stop ?? '' }) }))
    : isPlan
    ? (planView === 'routes' ? ['fastest', 'cheapest', 'leave', 'transfers'] : ['howTo'])
        .map((key) => ({ key, text: t(`plan.suggestions.${key}`) }))
    : isMetro
    ? (metroView === 'board' ? ['next', 'first', 'last'] : metroView === 'trip' ? ['next', 'fare', 'duration', 'last'] : ['howTo'])
        .map((key) => ({ key, text: t(`metro.suggestions.${key}`) }))
    : (hasSearch ? ['next', 'fastest', 'cheapest', 'last'] : [transport === 'hsr' ? 'routeHsr' : 'routeTra', 'howTo'])
        .map((key) => ({ key, text: t(`suggestions.${key}`) }));
  const baseGreeting = isBike
    ? t(bikeInfo ? 'bike.greeting' : 'bike.greetingNoSearch')
    : isBus
    ? t(busInfo?.view === 'stop' ? 'bus.greetingStop' : busInfo?.view === 'route' ? 'bus.greetingRoute' : busInfo?.view === 'favs' ? 'bus.greetingFavs' : busInfo?.view === 'nearby' ? 'bus.greetingNearby' : 'bus.greetingNoSearch')
    : isPlan
    ? t(planView === 'routes' ? 'plan.greetingRoutes' : planView === 'none' ? 'plan.greetingNoRoutes' : 'plan.greetingNoSearch')
    : isMetro
    ? t(metroView === 'board' ? 'metro.greetingBoard' : metroView === 'trip' ? 'metro.greetingTrip' : 'metro.greetingNoSearch')
    : hasSearch ? t('greeting') : t('greetingNoSearch');
  // 其他分頁稍早有資料，就提一句也可以問那些
  const greeting = otherTabs.length
    ? `${baseGreeting}${t('othersHint', { tabs: otherTabs.map((tab) => t(`tabNames.${tab}`)).join(t('tabJoin')) })}`
    : baseGreeting;

  const canSend = !busy && !exhausted && input.trim().length > 0;
  const charsLeft = Math.max(0, MAX_MESSAGE_CHARS - input.length);

  return createPortal(
    <div className={`fixed inset-0 z-[110] flex items-end md:items-end md:justify-end md:p-6 ${closing ? 'pointer-events-none' : ''}`} inert={closing}>
      <div className={`absolute inset-0 bg-slate-950/40 backdrop-blur-sm ${closing ? 'assistant-backdrop-out' : 'assistant-backdrop-in'}`} onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        onAnimationEnd={(e) => { if (closing && e.target === e.currentTarget && e.animationName === 'assistant-pop-out') setShown(false); }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rail-assistant-title"
        className={`relative w-full md:w-[440px] h-[88vh] md:h-[680px] md:max-h-[calc(100vh-3rem)] flex flex-col rounded-t-[1.75rem] md:rounded-[1.75rem] bg-slate-50 dark:bg-slate-950 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-2xl shadow-slate-900/25 overflow-hidden ${closing ? 'assistant-pop-out' : 'assistant-pop-in'} pb-[env(safe-area-inset-bottom)]`}
      >
        <header className="relative flex items-center gap-3 px-4 pt-4 pb-3.5 bg-white dark:bg-slate-900 border-b border-slate-200/70 dark:border-white/5">
          <div className={`pointer-events-none absolute inset-0 bg-gradient-to-b ${accent.wash} to-transparent`} aria-hidden="true" />
          <Avatar accent={accent} size="lg" />
          <div className="relative flex-1 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 id="rail-assistant-title" className="truncate text-base font-bold tracking-tight text-slate-900 dark:text-white">{t('title')}</h2>
              {quota && (
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[0.6875rem] font-semibold tabular-nums ring-1 ring-inset ${
                    exhausted
                      ? 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-400/10 dark:text-amber-200 dark:ring-amber-400/25'
                      : 'bg-white/80 text-slate-600 ring-slate-200 dark:bg-white/5 dark:text-slate-300 dark:ring-white/10'
                  }`}
                  title={exhausted ? t('exhausted', { limit: quota.limit }) : t('remaining', { n: quota.remaining, limit: quota.limit })}
                >
                  <span aria-hidden="true">{exhausted ? t('exhaustedShort') : t('remainingShort', { n: quota.remaining })}</span>
                  <span className="sr-only">{exhausted ? t('exhausted', { limit: quota.limit }) : t('remaining', { n: quota.remaining, limit: quota.limit })}</span>
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">{tx('subtitle')}</p>
          </div>
          {entries.length > 0 && (
            <button type="button" onClick={clear} aria-label={t('clear')} title={t('clear')} className={`relative ${ICON_BUTTON}`}>
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
          <button type="button" onClick={onClose} aria-label={t('close')} className={`relative -mr-1 ${ICON_BUTTON}`}>
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-5 space-y-4 soft-scrollbar" aria-live="polite">
          <AssistantRow accent={accent}>
            <Bubble role="assistant" label={t('bot')}>{greeting}</Bubble>
            {entries.length === 0 && (
              <div role="group" aria-labelledby="rail-assistant-suggestions" className="pt-1">
                <p id="rail-assistant-suggestions" className="mb-2 text-[0.6875rem] font-semibold tracking-wide text-slate-500 dark:text-slate-400">{t('suggestionsLabel')}</p>
                <div className="flex flex-wrap gap-2">
                  {suggestions.map(({ key, text }) => (
                    <button
                      key={key}
                      type="button"
                      disabled={busy || exhausted}
                      onClick={() => ask(text)}
                      className={`min-h-10 px-3.5 py-2 rounded-full border text-[0.8125rem] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:opacity-50 ${accent.chip}`}
                    >
                      {text}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </AssistantRow>
          {entries.map((entry) => entry.role === 'user' ? (
            <Bubble key={entry.id} role="user" label={t('you')} userClass={accent.solid}>{entry.text}</Bubble>
          ) : (
            <AssistantRow key={entry.id} accent={accent}>
              <Bubble role="assistant" label={t('bot')} error={entry.error}>{entry.text}</Bubble>
              {entry.locate && entry.locate.state !== 'done' && (
                <div role="group" aria-label={t('locate.use')} className="flex flex-wrap gap-2">
                  {entry.locate.state === 'busy' ? (
                    <Thinking accent={accent} text={t('locate.locating')} />
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => { const p = entry.locate!; void locateAndAnswer(p, entry.id); }}
                        className={`inline-flex items-center gap-1.5 min-h-10 px-3.5 py-2 rounded-full text-[0.8125rem] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-950 disabled:opacity-50 ${accent.solid}`}
                      >
                        <LocateFixed className="w-4 h-4" aria-hidden="true" />
                        {t('locate.use')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => declineLocate(entry.id)}
                        className="min-h-10 px-3.5 py-2 rounded-full border border-slate-200 bg-white text-[0.8125rem] font-semibold text-slate-700 transition-colors hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:opacity-50 dark:border-white/10 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-white/10"
                      >
                        {t('locate.decline')}
                      </button>
                    </>
                  )}
                </div>
              )}
              {entry.trains.length > 0 && (
                <ul className="space-y-2">
                  {entry.trains.map(({ leg, train }) => (
                    <li key={`${leg}-${train.no}`}><TrainChip train={train} leg={leg} accent={accent} /></li>
                  ))}
                </ul>
              )}
              {entry.route && onApplyRoute && (
                <button
                  type="button"
                  onClick={() => onApplyRoute(entry.route!)}
                  aria-label={t('applyRouteLabel', { origin: entry.route.originName, destination: entry.route.destName })}
                  className={`inline-flex items-center gap-1.5 min-h-10 px-3.5 py-2 rounded-full border text-[0.8125rem] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 ${accent.chip}`}
                >
                  <Search className="w-4 h-4" aria-hidden="true" />
                  {t('applyRoute')}
                </button>
              )}
            </AssistantRow>
          ))}
          {busy && (
            <AssistantRow accent={accent}>
              <Thinking accent={accent} text={tx('thinking')} />
            </AssistantRow>
          )}
        </div>

        <div className="bg-white dark:bg-slate-900 border-t border-slate-200/70 dark:border-white/5 px-3 pt-3 pb-3">
          <form
            className={`flex items-end gap-2 rounded-[1.375rem] border border-slate-200 bg-slate-50 py-1.5 pl-4 pr-1.5 transition-[border-color,box-shadow] focus-within:ring-4 dark:border-white/10 dark:bg-slate-800/70 ${accent.focus} ${exhausted ? 'opacity-60' : ''}`}
            onSubmit={(e) => { e.preventDefault(); void ask(input); }}
          >
            <label htmlFor="rail-assistant-input" className="sr-only">{t('inputLabel')}</label>
            <textarea
              id="rail-assistant-input"
              ref={inputRef}
              rows={1}
              value={input}
              maxLength={MAX_MESSAGE_CHARS}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void ask(input);
                }
              }}
              aria-describedby={charsLeft <= CHARS_HINT_AT ? 'rail-assistant-chars' : undefined}
              placeholder={exhausted ? t('exhausted', { limit: quota!.limit }) : tx('placeholder')}
              disabled={exhausted}
              className="flex-1 min-w-0 min-h-9 resize-none overflow-y-hidden bg-transparent py-2 text-[0.9375rem] leading-5 text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />
            <button
              type="submit"
              disabled={!canSend}
              aria-label={t('send')}
              className={`w-9 h-9 shrink-0 rounded-full grid place-items-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900 ${
                canSend ? accent.solid : 'bg-slate-200 text-slate-400 dark:bg-white/10 dark:text-slate-500'
              }`}
            >
              <ArrowUp className="w-[1.125rem] h-[1.125rem]" strokeWidth={2.5} aria-hidden="true" />
            </button>
          </form>
          {charsLeft <= CHARS_HINT_AT && !exhausted && (
            <p id="rail-assistant-chars" aria-live="polite" className={`mt-1.5 px-3 text-right text-[0.6875rem] font-semibold tabular-nums ${charsLeft === 0 ? 'text-amber-700 dark:text-amber-300' : 'text-slate-500 dark:text-slate-400'}`}>
              {charsLeft === 0 ? t('charsFull', { max: MAX_MESSAGE_CHARS }) : t('charsLeft', { n: charsLeft })}
            </p>
          )}
          <p className="mt-2 px-2 text-center text-[0.6875rem] leading-4 text-slate-500 dark:text-slate-400">
            {exhausted && quota && <span className="font-semibold text-amber-700 dark:text-amber-300">{t('exhausted', { limit: quota.limit })} </span>}
            {tx('disclaimer')}
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** 回覆列出的車次對回發問當下的 context，拿真實的時間與車種畫卡片。 */
function resolveTrains(reply: AssistantReply, context: AssistantContext) {
  return reply.trains.flatMap(({ leg, no }) => {
    const list = leg === 'return' ? context.returnTrains : context.outbound;
    const train = list.find((t) => t.no === no);
    return train ? [{ leg, train }] : [];
  });
}

/** 助理的頭像：分頁配色的圓角方塊加對話泡泡 */
function Avatar({ accent, size }: { accent: Accent; size: 'sm' | 'lg' }) {
  const box = size === 'lg' ? 'relative w-10 h-10 rounded-2xl' : 'w-7 h-7 rounded-xl';
  const icon = size === 'lg' ? 'w-5 h-5' : 'w-3.5 h-3.5';
  return (
    <div className={`${box} shrink-0 grid place-items-center ring-1 ring-inset ring-white/20 ${accent.solid}`} aria-hidden="true">
      <MessageCircleMore className={icon} />
    </div>
  );
}

/** 助理的一則：左邊頭像，右邊泡泡與它附帶的小卡、按鈕 */
function AssistantRow({ accent, children }: { accent: Accent; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      <Avatar accent={accent} size="sm" />
      <div className="min-w-0 flex-1 space-y-2.5">{children}</div>
    </div>
  );
}

/** 等候中：三個點加一句說明，減少動態效果時不跳動 */
function Thinking({ accent, text }: { accent: Accent; text: string }) {
  return (
    <div className="inline-flex items-center gap-2.5 rounded-2xl rounded-tl-md border border-slate-200/70 bg-white px-3.5 py-2.5 shadow-sm dark:border-white/10 dark:bg-slate-900" role="status">
      <span className="flex items-center gap-1" aria-hidden="true">
        {[0, 150, 300].map((delay) => (
          <span key={delay} className={`w-1.5 h-1.5 rounded-full ${accent.dot} animate-bounce motion-reduce:animate-none`} style={{ animationDelay: `${delay}ms` }} />
        ))}
      </span>
      <span className="text-xs text-slate-500 dark:text-slate-400">{text}</span>
    </div>
  );
}

function Bubble({ role, label, children, userClass, error }: { role: 'user' | 'assistant'; label: string; children: ReactNode; userClass?: string; error?: boolean }) {
  const isUser = role === 'user';
  const text = (
    <p
      className={`whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-[0.9375rem] leading-relaxed ${
        isUser
          ? `max-w-[82%] ${userClass ?? 'bg-blue-700 text-white'} rounded-tr-md`
          : error
            ? 'w-fit max-w-full border border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-400/20 dark:bg-amber-400/10 dark:text-amber-100 rounded-tl-md'
            : 'w-fit max-w-full border border-slate-200/70 bg-white text-slate-800 shadow-sm dark:border-white/10 dark:bg-slate-900 dark:text-slate-100 rounded-tl-md'
      }`}
    >
      <span className="sr-only">{label}: </span>
      {children}
    </p>
  );
  return isUser ? <div className="flex justify-end">{text}</div> : text;
}

function TrainChip({ train, leg, accent }: { train: AssistantTrain; leg: 'outbound' | 'return'; accent: Accent }) {
  const { t } = useTranslation(NS);
  const minutes = durationMinutes(train);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const duration = h ? t('duration', { h, m }) : t('durationMin', { m });
  return (
    <div className="relative overflow-hidden rounded-2xl border border-slate-200/70 bg-white pl-4 pr-3.5 py-2.5 shadow-sm dark:border-white/10 dark:bg-slate-900">
      <span className={`absolute inset-y-0 left-0 w-1 ${accent.rail}`} aria-hidden="true" />
      <div className="flex items-center gap-2 text-xs">
        <p className="min-w-0 truncate font-semibold text-slate-600 dark:text-slate-300">
          {leg === 'return' && <span className="mr-1 text-slate-500 dark:text-slate-400">{t('returnLeg')}</span>}
          {train.type ? `${train.type} ` : ''}{t('trainNo', { no: train.no })}
        </p>
        {train.delayMin !== undefined && (
          <span className={`ml-auto shrink-0 rounded-full px-2 py-0.5 text-[0.6875rem] font-bold ${train.delayMin > 0 ? 'bg-red-50 text-red-700 dark:bg-red-400/10 dark:text-red-300' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-300'}`}>
            {train.delayMin > 0 ? t('delay', { m: train.delayMin }) : t('onTime')}
          </span>
        )}
      </div>
      <div className="mt-1 flex items-baseline gap-3">
        <p className="text-lg font-bold tracking-tight tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
          {train.dep}<span className="mx-1.5 font-normal text-slate-400" aria-hidden="true">→</span><span className="sr-only"> → </span>{train.arr}
        </p>
        <p className="ml-auto text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">{duration}{train.fare ? ` · NT$${train.fare}` : ''}</p>
      </div>
    </div>
  );
}
