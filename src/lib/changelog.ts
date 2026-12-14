/**
 * changelog.ts — 功能更新記錄, shown from the side menu (ChangelogModal).
 *
 * Hand-written from the git history, for riders: one entry per change a rider can
 * see or feel, in plain words. Leave out what they cannot (quotas, caching, logging,
 * refactors, tests). Dates are the day the change went live, Taipei time; newest day
 * first. Every entry needs both languages. `npm run test:changelog` pins the shape.
 *
 * i18n: the two languages of an entry are written side by side here, so one cannot be
 * forgotten, and `changelogBundle` turns them into an i18next namespace
 * (`CHANGELOG_NS`, key `<date>.<index>`). ChangelogModal registers that namespace when
 * its lazy chunk loads, so the entries stay out of the entry bundle, and reads every
 * entry through `t()` like the rest of the app. The dialog's own labels (title, 新增／
 * 修改／移除 …) are ordinary keys under `changelog` in `src/i18n.ts`. A new language is
 * one more field per entry plus one more `ChangelogLang`.
 *
 * When you ship a rider-visible change, add it here in the same commit.
 */

export type ChangeKind = 'added' | 'changed' | 'removed';

export interface ChangeItem {
  kind: ChangeKind;
  zh: string;
  en: string;
}

export interface ChangeDay {
  /** YYYY-MM-DD, Taipei. */
  date: string;
  items: ChangeItem[];
}

/** The i18next namespace the entries are registered under. */
export const CHANGELOG_NS = 'changelog';

/** i18next language code → the field of a ChangeItem that holds its text. */
export const CHANGELOG_LANGS = { 'zh-TW': 'zh', en: 'en' } as const;
export type ChangelogLang = keyof typeof CHANGELOG_LANGS;

/** The i18next key of one entry inside CHANGELOG_NS. */
export const changeKey = (date: string, index: number) => `${date}.${index}`;

/** The entries of one language as an i18next resource bundle: { '<date>': { '<index>': text } }. */
export function changelogBundle(lang: ChangelogLang): Record<string, Record<string, string>> {
  const field = CHANGELOG_LANGS[lang];
  const bundle: Record<string, Record<string, string>> = {};
  for (const day of CHANGELOG) {
    bundle[day.date] = Object.fromEntries(day.items.map((item, i) => [String(i), item[field]]));
  }
  return bundle;
}

export const CHANGELOG: readonly ChangeDay[] = [
  {
    date: '2026-12-14',
    items: [
      { kind: 'added', zh: '台鐵、高鐵的「問 AI」不用先搜尋了：問的時候講出起訖站，例如「台北到台中下一班幾點」「明天高鐵左營到台北最晚一班」，助理會直接讀本站的時刻表和票價回答，還能接著問「那最後一班呢」「明天呢」「那到彰化呢」。回答下方有「帶入查詢」按鈕，按了就幫你填好起訖站和日期查詢；誤點和剩餘座位要查詢後才看得到。', en: 'On the TRA and HSR tabs, "Ask AI" no longer needs a search first. Name both stations, such as "next train from Taipei to Taichung" or "last HSR from Zuoying to Taipei tomorrow", and it answers from our timetables and fares. You can follow up with "and the last one?", "what about tomorrow?" or "and to Changhua?". A "Show in search" button under the answer fills in the stations and date and runs the search; delays and free seats show once you search.' },
      { kind: 'changed', zh: '「問 AI」的對話視窗打開時，會從按鈕的位置由小變大彈開，關閉時再縮回按鈕；手機設定「減少動態效果」時不播動畫。', en: 'The "Ask AI" chat now springs open from its button and shrinks back into it when closed. There is no animation when your device is set to reduce motion.' },
      { kind: 'changed', zh: '「問 AI」的輸入框會隨字數長高，最多三行；每個問題最多 50 字，快到上限時會顯示還能打幾字。', en: 'The "Ask AI" text box now grows as you type, up to three lines. Each question can be up to 50 characters, and a counter shows how many are left near the limit.' },
      { kind: 'changed', zh: '「問 AI」的圖示從星星換成對話泡泡，一看就知道是可以聊天問問題的地方。', en: 'The "Ask AI" icon is now a chat bubble instead of sparkles, so it reads as a place to ask questions.' },
      { kind: 'changed', zh: '「問 AI」對話視窗換了新樣子：標題旁直接顯示今天還能問幾次，建議問題放進對話裡，回答前有等候動畫，提到的車次改成更好讀的小卡，輸入框和送出鍵合成一條。按鈕與白字的顏色也調深一些，在戶外比較看得清楚。', en: 'The "Ask AI" chat has a new look. How many questions you have left today now sits next to the title, suggested questions appear in the chat, a typing indicator shows while it answers, trains it mentions are easier-to-read cards, and the text box and send button are one bar. Buttons with white text are a little darker so they are easier to read outdoors.' },
    ],
  },
  {
    date: '2026-12-11',
    items: [
      { kind: 'added', zh: '台鐵、高鐵分頁新增「問 AI」乘車助理：用你這次查到的時刻回答「下一班幾點」「哪班最快、最便宜」「回程末班車」這類問題，回答裡的車次會附上時間與誤點；只談台灣的鐵路乘車，不會自己編出時刻或票價，還沒查詢時會請你先搜尋。每台裝置每天可以問 10 次，台灣時間 0 點重算。', en: 'TRA and HSR tabs now have an "Ask AI" riding assistant. It answers from the times you just looked up, such as the next train, the fastest or cheapest one, or the last train back, and shows each train it mentions with its times and delay. It only covers rail travel in Taiwan, never makes up times or fares, and asks you to search first if you have not. Each device can ask 10 questions a day, reset at midnight Taiwan time.' },
      { kind: 'added', zh: '捷運分頁也能「問 AI」：在到站看板問「下一班幾分到」「末班車幾點」，在站到站結果問票價、要坐多久、下一班幾點開。回答只用畫面上的資料，即時和表定會分開說，擁擠度是歷史資料；和台鐵、高鐵共用每天 10 次。', en: 'The metro tab now has "Ask AI" too. On the arrivals board, ask when the next or last train comes; on a station-to-station result, ask the fare, the ride time or when the next train leaves. Answers only use what is on screen, say whether a time is live or scheduled, and treat crowding as historical. The 10 questions a day are shared with the TRA and HSR tabs.' },
      { kind: 'added', zh: '「規劃」分頁也能「問 AI」：規劃好路線後，可以問哪條最快、最便宜、什麼時候要出發、轉乘最少或要走多久。回答只用這次規劃到的路線，票價只算每段都有價錢的路線，也不含計程車和單車的費用；和其他分頁共用每天 10 次。', en: 'The planner tab now has "Ask AI" too. After planning, ask which route is fastest or cheapest, when to leave, which has the fewest transfers or how much walking there is. Answers only use the routes you planned, compare fares only for routes priced on every ride, and never include taxi or bike costs. The 10 questions a day are shared with the other tabs.' },
      { kind: 'added', zh: '「公車」分頁也能「問 AI」：打開站牌或路線後，可以問「307 還要多久」「哪班最快來」「這站有哪些公車」「還有車嗎」。回答只用畫面上的到站時間，資料過期就不報分鐘數，也不會報公車票價；和其他分頁共用每天 10 次。', en: 'The bus tab now has "Ask AI" too. With a stop or route open, ask how long until the 307, which bus comes first, which buses stop here, or whether buses are still running. Answers only use the arrival times on screen, give no minutes once the data is out of date, and never quote a bus fare. The 10 questions a day are shared with the other tabs.' },
      { kind: 'added', zh: '「單車」分頁也能「問 AI」：問「最近哪裡借得到車」「哪裡可以還車」「有電輔車嗎」「這站還有幾台」。回答只用畫面上的站點和車數，車數超過 10 分鐘就不報數字，也不會報 YouBike 費率；和其他分頁共用每天 10 次。', en: 'The bike tab now has "Ask AI" too. Ask where to rent or return a bike nearby, whether there are e-bikes, or how many bikes a dock has. Answers only use the docks and counts on screen, give no counts once they are over 10 minutes old, and never quote a YouBike fare. The 10 questions a day are shared with the other tabs.' },
      { kind: 'added', zh: '在任何分頁都能問其他功能：例如在台鐵分頁問「剛剛查的捷運還要多久」，助理會用你這次開著網站時在那個分頁查到的資料回答，並說是幾點查到的；即時資料過一段時間就不再報數字。這些資料只留在這個瀏覽器分頁，關掉就清除。每天 10 次是所有分頁一起算。', en: 'Ask about any feature from any tab: on the TRA tab, for example, ask about the metro station you looked up earlier. The assistant answers from what you looked up on that tab during this visit and says what time it was read; live figures are dropped once they are out of date. This data stays in this browser tab and is cleared when you close it. The 10 questions a day count across all tabs together.' },
      { kind: 'added', zh: '可以問助理「離我最近的高鐵站」「附近的捷運站」「最近的 YouBike」「我現在在哪」：助理會先在對話裡問你要不要用目前位置，你按了才會跳出瀏覽器的位置詢問。最近的站在你的瀏覽器裡算，只把站名和距離交給助理，座標不會給 AI，也不會存起來；不想分享也可以按「不用了」。助理目前還不能查天氣。', en: 'You can ask the assistant for the nearest THSR, metro or YouBike station, or where you are. It first asks in the chat whether to use your location, and your browser asks only after you tap. The nearest stations are worked out in your browser and only their names and distances reach the assistant; your coordinates are not given to the AI or saved, and you can tap "No thanks" instead. The assistant cannot look up the weather yet.' },
    ],
  },
  {
    date: '2026-11-16',
    items: [
      { kind: 'changed', zh: '開啟網站時不再跳出「是否允許分享位置」的詢問。要用目前位置時，按查詢按鈕旁的定位圖示，位置會記在這台裝置 30 天，台鐵、高鐵、捷運、公車、單車共用；從沒定位過時，起點站先依網路位置帶入附近的車站，可能不準，可隨時改選。', en: 'The site no longer asks to share your location when it opens. Tap the locate icon beside the search button to use where you are; the position is kept on this device for 30 days and shared by rail, HSR, metro, bus and bike. If you have never located, the origin starts at a station near your network location, which may be off, and you can change it any time.' },
      { kind: 'changed', zh: '從捷運、公車、單車或規劃切回台鐵／高鐵時，保留原本的起訖站與查詢結果，不再變成「選擇車站」空白；台鐵查詢後切到高鐵，也不會被帶入另一條線上同編號的車站。', en: 'Switching back to TRA or HSR from metro, bus, bike or the planner now keeps your stations and results instead of leaving the form blank, and moving from a TRA search to HSR no longer fills in unrelated stations that share the same station number.' },
      { kind: 'changed', zh: '「單車」沒有定位時，搜尋站點改依網路位置排序：在臺北搜尋「市政府」會先列出臺北市政府，而不是其他縣市的同名站；因為網路位置不精確，這時不顯示距離。', en: 'Without a location, bike dock search is now ordered by your network location, so searching "City Hall" in Taipei lists Taipei City Hall before same-named docks in other cities. Distances are hidden then, because a network location is not precise.' },
    ],
  },
  {
    date: '2026-11-13',
    items: [
      { kind: 'changed', zh: '「規劃」結果改為精簡路線列表：每條路線列出總時間、起訖時刻、票價、每段步行分鐘與搭乘路線，以及第一班車幾分鐘後從哪一站發車；上方分頁依「大眾運輸」「單車接駁」「計程車接駁」自動分類並標出各類最快時間，預設開啟最快的一類，同一班車只列一次。', en: 'Trip planner results are now a compact list: each route shows its total time, clock times, fare, every walk and line, and when the first ride leaves from which stop. Tabs at the top sort the routes into transit, bike + transit and taxi + transit, each with its fastest time, opening on the quickest, and the same train or bus is listed once.' },
    ],
  },
  {
    date: '2026-11-10',
    items: [
      { kind: 'added', zh: '側邊選單新增「功能更新記錄」，列出近期新增、修改與移除的功能。', en: 'A “What’s new” list in the side menu, showing recently added, changed and removed features.' },
      { kind: 'added', zh: '新增「公車到站查詢」與「YouBike 站點查詢」說明頁，含各城市收錄的公車路線數與常見問題。', en: 'New “Bus Arrivals” and “YouBike Stations” guide pages, with bus route counts per city and common questions.' },
      { kind: 'changed', zh: '側邊選單改為四角圓弧的浮動卡片並縮窄，移除標題下方的說明文字。', en: 'The side menu is now a narrower floating card with rounded corners, without the line under its title.' },
      { kind: 'changed', zh: '捷運、公車、單車、規劃分頁各有自己的網頁標題，瀏覽器分頁與書籤不再顯示成台鐵時刻表。', en: 'The Metro, Bus, Bike and Plan tabs now have their own page titles, so the browser tab and bookmarks no longer read as a TRA timetable.' },
      { kind: 'changed', zh: '「熱門路線」的台鐵／高鐵標籤與首頁 GO 標記文字加深，小字更好讀；螢幕閱讀器可直接跳到主要內容。', en: 'The TRA / THSR tags in Popular Routes and the GO mark on the home screen are darker, so the small text is easier to read; screen readers can jump straight to the main content.' },
      { kind: 'changed', zh: '搜尋班次後，頁面下方的「熱門路線」跑馬燈照常顯示。', en: 'The Popular Routes ticker now stays at the bottom of the page after you search.' },
      { kind: 'changed', zh: '網路不穩時，分頁或視窗載入失敗會顯示提示與「重新整理」按鈕，不再整頁空白。', en: 'When a tab or window fails to load on a weak connection, a notice with a Reload button appears instead of a blank page.' },
    ],
  },
  {
    date: '2026-11-09',
    items: [
      { kind: 'added', zh: '新增「公車」分頁：臺北、新北、桃園、臺中、高雄市區公車的附近站牌地圖、各路線預估到站時間、完整停靠站、路線鍵盤與常用站牌。', en: 'New Bus tab: city buses in Taipei, New Taipei, Taoyuan, Taichung and Kaohsiung, with a map of nearby stops, estimated arrivals per route, full stop lists, a route keypad and favourite stops.' },
      { kind: 'added', zh: '新增「單車」分頁：全台 14 個 YouBike 營運區站點的即時可借車輛與可還空位，可切換地圖／列表與借車／還車、搜尋站名並收藏常用站。', en: 'New Bike tab: live bikes and empty docks at YouBike stations in all 14 operating areas, with map / list views, rent / return modes, search and favourite stations.' },
      { kind: 'changed', zh: '導覽改版：頁首變矮，設定、語言與意見回饋移到側邊選單，六個分頁改放在畫面底部；往下捲動時導覽列自動隱藏。', en: 'New navigation: a shorter header, settings, language and feedback moved into a side menu, and the six tabs moved to the bottom; the bars hide while you scroll down.' },
      { kind: 'changed', zh: '公車與單車：地圖填滿第一個畫面，搜尋結果依距離排序，列表更精簡。', en: 'Bus and Bike: the map fills the first screen, search results are ranked by distance, and the lists are more compact.' },
      { kind: 'changed', zh: '單車：只取得臺北市資料時會清楚標示，不再顯示「附近沒有站點」。', en: 'Bike: when only Taipei City data is available the page says so, instead of “no stations nearby”.' },
      { kind: 'removed', zh: '移除查詢結果下方的「行程準備」推廣卡片。', en: 'Removed the “Trip prep” sponsored cards below search results.' },
    ],
  },
  {
    date: '2026-11-06',
    items: [
      { kind: 'added', zh: '捷運站到站：淡海輕軌可查行車時間；三鶯線與環狀線之間可經台北捷運規劃；文湖線、台中捷運顯示營運單位公布的班距。', en: 'Metro station-to-station: travel times for the Danhai LRT, routes between the Sanying and Circular lines via Taipei Metro, and the operator’s published headway for the Wenhu line and Taichung MRT.' },
      { kind: 'changed', zh: '捷運跨線查詢：行經文湖線、台中捷運的行程不再顯示 0 班，改列出第一段的實際班次，後段標示「依現場班次」。', en: 'Metro cross-line search: trips through the Wenhu line or Taichung MRT no longer show 0 departures; the first leg lists real departures and later legs read “Next train on site”.' },
      { kind: 'changed', zh: '修正淡水信義線往象山方向查無班次，以及桃園機場捷運、高雄輕軌行車時間過長的問題。', en: 'Fixed missing departures toward Xiangshan on the Tamsui–Xinyi line, and travel times that were far too long on the Taoyuan Airport MRT and Kaohsiung LRT.' },
      { kind: 'changed', zh: '高雄輕軌到站看板依順行／逆行分開顯示；桃園機場捷運的普通車與直達車標示更正，直達車不再列在不停靠的車站。', en: 'The Kaohsiung LRT arrivals board is split by direction round the ring; Taoyuan Airport MRT commuter and express labels are corrected, and expresses no longer appear at stations they skip.' },
      { kind: 'changed', zh: '捷運營運正常時，不再顯示「正常營運」公告。', en: 'Metro: the “normal service” notice is no longer shown when nothing is wrong.' },
      { kind: 'removed', zh: '移除捷運逐節車廂擁擠度色條（官方資料沒有這項資訊），保留標示「歷史」的典型擁擠度。', en: 'Removed the per-car metro crowding bars (the official data has no such reading); the typical crowding labelled “historical” stays.' },
    ],
  },
  {
    date: '2026-11-05',
    items: [
      { kind: 'changed', zh: '查詢更快：時刻表先顯示，即時誤點隨後補上。', en: 'Faster searches: the timetable appears first and live delays are laid over it when they arrive.' },
      { kind: 'changed', zh: '查不到結果時，改顯示同一查詢上次取得的真實結果並標示時間；篩選後沒有車次會顯示「沒有符合條件的班次」。', en: 'When a search returns nothing, the last real result for the same search is shown with its time; a filter that leaves no trains says “no matching trains”.' },
      { kind: 'changed', zh: '點選最近搜尋會切到對應的分頁並直接顯示結果。', en: 'Tapping a recent search switches to its tab and shows the results straight away.' },
      { kind: 'changed', zh: '同一個分頁長時間開著時，會提示重新整理以繼續取得即時資料。', en: 'A tab left open for a long time now asks you to reload to keep receiving live data.' },
      { kind: 'removed', zh: '移除列車異動警報橫幅與「今日停駛」標示。', en: 'Removed the rail alert banner and the “cancelled today” label.' },
      { kind: 'removed', zh: '移除所有示意資料：資料取得失敗時一律顯示「無資料」。', en: 'Removed all placeholder data: when a source fails the page now says “no data”.' },
    ],
  },
  {
    date: '2026-11-04',
    items: [
      { kind: 'changed', zh: '來回票的回程分頁展開車次時，停靠站改以回程日期查詢。', en: 'Round trips: expanding a train on the return tab now loads its stops for the return date.' },
      { kind: 'changed', zh: '台鐵即時誤點：分頁在背景、閒置一段時間或深夜時暫停更新，回到頁面操作後恢復。', en: 'TRA live delays pause while the tab is in the background, idle for a while or overnight, and resume when you return.' },
    ],
  },
  {
    date: '2026-11-03',
    items: [
      { kind: 'changed', zh: '定位按鈕記住的位置由台鐵、高鐵、捷運共用：按一次，三個分頁各自帶入最近的車站。', en: 'The location saved by the locate button is shared by TRA, THSR and Metro: one tap gives each tab its own nearest station.' },
    ],
  },
  {
    date: '2026-10-31',
    items: [
      { kind: 'changed', zh: '每日時刻表改為每天更新（原本每四天一次），持續涵蓋未來 14 天。', en: 'Daily timetables now refresh every day (previously every four days) and keep covering the next 14 days.' },
    ],
  },
  {
    date: '2026-10-28',
    items: [
      { kind: 'added', zh: '列車位置：今天的班次會在列表上顯示列車大約行駛到哪裡；明細加入起訖站位置條，手機版停靠站清單自動跟隨列車。', en: 'Train position: today’s trains show roughly where they are on the list; the detail view adds an origin-to-destination strip, and on phones the stop list follows the train.' },
    ],
  },
  {
    date: '2026-10-27',
    items: [
      { kind: 'changed', zh: '定位記憶延長為 30 天：允許過定位後，再次造訪會直接帶入最近的車站。', en: 'Location memory now lasts 30 days: once you have allowed location, a return visit fills in your nearest station.' },
    ],
  },
  {
    date: '2026-10-22',
    items: [
      { kind: 'added', zh: '高鐵對號座剩餘座位：班次卡片與明細顯示標準、商務車廂是有位、座位有限還是售完。', en: 'THSR reserved-seat availability: each train shows whether standard and business cars are available, limited or sold out.' },
      { kind: 'added', zh: '台鐵全線即時誤點：已離站或還在遠方的列車也會顯示誤點，誤點班次的時間改以紅字顯示順延後的時間。', en: 'Network-wide TRA live delays: trains already past your station or still far away show their delay too, with delayed times shown in red.' },
      { kind: 'added', zh: '台鐵支線轉乘：停靠站與轉乘指南顯示集集線、深澳線等支線的同站轉乘資訊。', en: 'TRA branch-line transfers: stops and the transfer guide show same-station changes to branch lines such as the Jiji and Shen’ao lines.' },
      { kind: 'changed', zh: '依官方轉乘資料與車站座標校正台鐵車站的捷運、輕軌與高鐵轉乘資訊。', en: 'Metro, light-rail and THSR transfer information at TRA stations corrected against official transfer data and station coordinates.' },
      { kind: 'changed', zh: '重新載入查詢過的頁面時不再自動重新查詢；重複查詢同一路線不會多一筆瀏覽紀錄。', en: 'Reloading a searched page no longer searches again by itself, and repeating the same search no longer adds a browser-history entry.' },
      { kind: 'removed', zh: '列車明細的停靠站不再顯示「第 N 站」。', en: 'The stop list in train details no longer shows “stop N”.' },
    ],
  },
  {
    date: '2026-10-20',
    items: [
      { kind: 'changed', zh: '定位詢問調整為只在第一次造訪時詢問一次，拒絕後不會再詢問。', en: 'The location prompt now appears once, on your first visit, and never again after you decline.' },
      { kind: 'changed', zh: '規劃分頁取得定位後，會自動以目前位置作為起點。', en: 'The Plan tab uses your current position as the origin once a location fix arrives.' },
    ],
  },
  {
    date: '2026-10-16',
    items: [
      { kind: 'added', zh: '捷運到站看板、站到站與規劃分頁加入定位按鈕，按下才詢問並取得最新位置。', en: 'Locate buttons on the metro arrivals board, station-to-station search and the Plan tab; location is requested only when you tap.' },
      { kind: 'changed', zh: '開啟頁面時不再主動詢問定位，改用上次的最近車站。', en: 'Opening the page no longer asks for your location; it uses your last nearest station instead.' },
      { kind: 'changed', zh: '修正規劃分頁的起訖欄位在手機上被截斷，以及到站看板站名被圖示擠掉的問題。', en: 'Fixed the Plan tab’s origin and destination fields being cut off on phones, and station names squeezed out by icons on the arrivals board.' },
    ],
  },
  {
    date: '2026-10-15',
    items: [
      { kind: 'changed', zh: '網站圖示改為藍底雙窗設計，並補上 iPhone 主畫面用的圖示。', en: 'New site icon (two windows on blue), plus a proper icon for the iPhone home screen.' },
    ],
  },
  {
    date: '2026-10-14',
    items: [
      { kind: 'added', zh: '列車明細的轉乘公車：可收藏常用路線並查看附近其他站牌的更多路線。', en: 'Connecting buses in train details: save favourite routes and see more routes from other nearby stops.' },
      { kind: 'added', zh: '轉乘公車與 YouBike 面板新增重新整理按鈕。', en: 'A refresh button on the connecting-bus and YouBike panels.' },
      { kind: 'changed', zh: '首頁頁尾加入熱門路線時刻表連結；台鐵、高鐵總覽頁改為列出全部路線。', en: 'Popular route timetables are linked from the homepage footer, and the TRA and THSR overview pages now list every route.' },
    ],
  },
  {
    date: '2026-10-10',
    items: [
      { kind: 'added', zh: '新增「關於本站、資料與隱私」頁面，說明資料來源、更新頻率與記錄的內容。', en: 'New “About, data & privacy” page covering data sources, refresh cadence and what is logged.' },
    ],
  },
];
