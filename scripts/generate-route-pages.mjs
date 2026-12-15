/**
 * Generates static SEO landing pages for popular TRA / THSR routes.
 * Each page is a self-contained HTML doc with its own <title>, meta, H1 and
 * — crucially — REAL data pulled from the committed TDX datasets (fastest
 * journey time, weekday/weekend direct frequency, first/last departure, intermediate
 * stops, and THSR fares). This turns thin templated pages into genuinely
 * useful content so Google indexes them instead of flagging them as
 * "Discovered – currently not indexed" / scaled content.
 *
 * Output: public/routes/<transport>/<origin-slug>-to-<dest-slug>/index.html
 * Sitemap: overwrites public/sitemap.xml including all generated URLs.
 *
 * Run: node scripts/generate-route-pages.mjs
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const SITE = (process.env.APP_URL || process.env.VITE_APP_URL || 'https://taiwanrail.vercel.app').replace(/\/+$/, '');
// The owner's travel-planning site. Route pages (zh only — that site is zh-TW) mention its
// long-weekend page, since 連假 is when most riders book long-distance trains. Bump the year
// when the next official calendar is out (RoamJelly: npm run sync:tw-calendar -- <year>).
const ROAMJELLY_HOLIDAYS = { year: 2027, url: 'https://roam-jelly-web.vercel.app/holidays/2027/' };
const TDX_SOURCE = 'https://tdx.transportdata.tw/';
const OUT_ROOT = resolve(process.cwd(), 'public');
const DATA_ROOT = join(OUT_ROOT, 'data');
const SITEMAP_LASTMOD = process.env.SITEMAP_LASTMOD || new Date().toISOString().slice(0, 10);

// --- Analytics -------------------------------------------------------------
// These pages are standalone HTML documents — they never load the SPA, so they do
// NOT inherit the Google tag from index.html. Without this snippet the tag covers
// only the two SPA entry points ("/" and "/en/"); the other 288 URLs in the sitemap
// — i.e. everything organic search actually lands on — report nothing, which is why
// a freshly installed GA4 property sits at "no data received".
// The ID must stay identical to the one in index.html; verify-seo.mjs pins both.
// This is the one external script route pages are allowed to load: it is async, it
// carries no render-blocking work, and the page content stays fully readable
// without JavaScript. Do not add any other external script here.
const GA_MEASUREMENT_ID = 'G-CFHMNS5L4S';
const gaSnippet = `<script async src="https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}"></script>
    <script>
      window.dataLayer = window.dataLayer || [];
      function gtag(){dataLayer.push(arguments);}
      gtag('js', new Date());
      gtag('config', '${GA_MEASUREMENT_ID}');
    </script>`;

// --- Publisher identity ------------------------------------------------------
// One Organization @id for the whole site. index.html declares the full node, but
// generated pages never load index.html, so each one repeats the same @id with its
// core fields instead of leaving `publisher` dangling. /about/ is the page that says
// who runs the site, where the data comes from and what is logged — the trust page
// a data site needs in place of article author boxes — and every page links to it.
const ORGANIZATION_ID = `${SITE}/#organization`;
const ABOUT_PATH = '/about/';
const publisherNode = {
  '@type': 'Organization',
  '@id': ORGANIZATION_ID,
  name: 'Taiwanrail',
  alternateName: '鐵道查詢',
  url: `${SITE}/`,
  logo: `${SITE}/pwa-512x512.png`,
  publishingPrinciples: `${SITE}${ABOUT_PATH}`,
};
// The footer names where the page's data comes from. TDX is the default; a page whose
// data is not TDX (the YouBike hub) passes its own source — crediting TDX there would
// be a false attribution, on the page and in every AI answer that quotes it.
const TDX_FOOTER_SOURCE = {
  url: TDX_SOURCE,
  zhPrefix: '資料來源：交通部 ', zh: 'TDX 運輸資料流通服務平臺',
  enPrefix: 'Data source: ', en: 'Taiwan MOTC TDX',
};
const siteFooter = (isEnglish, source = TDX_FOOTER_SOURCE) => `<p style="margin-top:40px;color:#94a3b8;font-size:12px;">${isEnglish ? source.enPrefix : source.zhPrefix}<a href="${source.url}" rel="external noopener noreferrer">${isEnglish ? source.en : source.zh}</a> · <a href="${SITE}${isEnglish ? '/en' : ''}${ABOUT_PATH}">${isEnglish ? 'About, data &amp; privacy' : '關於本站、資料與隱私'}</a></p>`;

// --- Station catalogue -----------------------------------------------------
// IDs are TDX StationID values (verified against public/data/*-stations.json).
// NOTE: TRA and THSR are separate numbering systems — do not mix them.
const S = {
  // TRA (Taiwan Railways)
  keelung:   { id: '0900', zh: '基隆', en: 'Keelung' },
  songshan:  { id: '0990', zh: '松山', en: 'Songshan' },
  taipei:    { id: '1000', zh: '臺北', en: 'Taipei' },
  banqiao:   { id: '1020', zh: '板橋', en: 'Banqiao' },
  hsinchu:   { id: '1210', zh: '新竹', en: 'Hsinchu' },
  miaoli:    { id: '3160', zh: '苗栗', en: 'Miaoli' },
  taichung:  { id: '3300', zh: '臺中', en: 'Taichung' },
  chiayi:    { id: '4080', zh: '嘉義', en: 'Chiayi' },
  tainan:    { id: '4220', zh: '臺南', en: 'Tainan' },
  kaohsiung: { id: '4400', zh: '高雄', en: 'Kaohsiung' },
  hualien:   { id: '7000', zh: '花蓮', en: 'Hualien' },
  taitung:   { id: '6000', zh: '臺東', en: 'Taitung' },
  yilan:     { id: '7190', zh: '宜蘭', en: 'Yilan' },
  jiaoxi:    { id: '7210', zh: '礁溪', en: 'Jiaoxi' },
  luodong:   { id: '7160', zh: '羅東', en: 'Luodong' },
  fulong:    { id: '7290', zh: '福隆', en: 'Fulong' },
  ruifang:   { id: '7360', zh: '瑞芳', en: 'Ruifang' },
  // THSR (High Speed Rail)
  hsrNangang:  { id: '0990', zh: '南港', en: 'Nangang' },
  hsrTaipei:   { id: '1000', zh: '臺北', en: 'Taipei' },
  hsrBanqiao:  { id: '1010', zh: '板橋', en: 'Banqiao' },
  hsrTaoyuan:  { id: '1020', zh: '桃園', en: 'Taoyuan' },
  hsrHsinchu:  { id: '1030', zh: '新竹', en: 'Hsinchu' },
  hsrMiaoli:   { id: '1035', zh: '苗栗', en: 'Miaoli' },
  // `aka` is the name riders search with when it differs from the station name:
  // Search Console shows 「台北到高雄高鐵」, never 「左營」, and 「板橋到烏日」 for 臺中.
  // `akaInTitle` puts it in the <title> / <h1> too; 烏日 stays in body copy only,
  // because 板橋→臺中 is the site's top page and its title already ranks.
  hsrTaichung: { id: '1040', zh: '臺中', en: 'Taichung', aka: '烏日' },
  hsrChanghua: { id: '1043', zh: '彰化', en: 'Changhua' },
  hsrYunlin:   { id: '1047', zh: '雲林', en: 'Yunlin' },
  hsrChiayi:   { id: '1050', zh: '嘉義', en: 'Chiayi' },
  hsrTainan:   { id: '1060', zh: '臺南', en: 'Tainan' },
  hsrZuoying:  { id: '1070', zh: '左營', en: 'Zuoying', aka: '高雄', akaEn: 'Kaohsiung', akaInTitle: true },
};

// --- TRA route selection ---------------------------------------------------
// Which ODs deserve a page cannot be derived from anything in this repo: the
// footfall dataset is a 0-8 crowding level (almost every station reads 7), raw
// service count favours commuter hops (板橋→臺北 carries 175 services), and journey
// time favours slow local trains (七堵→北湖 takes 95 minutes). Selecting purely on
// data produces pages nobody searches for — exactly the thin, scaled content
// Google penalises.
//
// So station choice is an editorial judgement (county gateways plus destinations
// people actually travel to) and the data only filters it: enough direct services
// to fill a timetable, and long enough to be a trip someone looks up rather than a
// commute they already know. Search Console query data would be a better selector
// and should replace this list once it is available.
const TRA_HUB_STATION_NAMES = [
  '基隆', '南港', '松山', '臺北', '板橋', '桃園', '中壢', '新竹', '竹南', '苗栗',
  '臺中', '彰化', '員林', '斗六', '嘉義', '臺南', '高雄', '新左營', '屏東', '潮州',
  '枋寮', '臺東', '知本', '關山', '池上', '玉里', '鳳林', '花蓮', '蘇澳新', '羅東',
  '宜蘭', '礁溪', '福隆', '瑞芳', '平溪', '集集', '水里', '日南', '追分', '汐科',
];
const TRA_MIN_SERVICES = 25;
const TRA_MIN_FASTEST_MIN = 105;

const ROUTES_SEED = [
  { transport: 'train', from: S.taipei,    to: S.kaohsiung },
  { transport: 'train', from: S.taipei,    to: S.hualien },
  { transport: 'train', from: S.taipei,    to: S.taichung },
  { transport: 'train', from: S.taipei,    to: S.hsinchu },
  { transport: 'train', from: S.taipei,    to: S.yilan },
  { transport: 'train', from: S.taipei,    to: S.tainan },
  { transport: 'train', from: S.hualien,   to: S.taitung },
  { transport: 'train', from: S.taichung,  to: S.kaohsiung },
  { transport: 'train', from: S.banqiao,   to: S.kaohsiung },
  { transport: 'hsr',   from: S.hsrNangang,  to: S.hsrZuoying },
  { transport: 'hsr',   from: S.hsrTaipei,   to: S.hsrZuoying },
  { transport: 'hsr',   from: S.hsrTaipei,   to: S.hsrTaichung },
  { transport: 'hsr',   from: S.hsrTaipei,   to: S.hsrTainan },
  { transport: 'hsr',   from: S.hsrTaipei,   to: S.hsrHsinchu },
  { transport: 'hsr',   from: S.hsrTaichung, to: S.hsrZuoying },
  { transport: 'hsr',   from: S.hsrBanqiao,  to: S.hsrTaichung },
  { transport: 'hsr',   from: S.hsrTaoyuan,  to: S.hsrTaichung },

  // --- Long-tail additions (2026-08) ------------------------------------
  // Queries people actually type that the threshold-based expansion cannot reach:
  //  * TRA tourist runs are too short for TRA_MIN_FASTEST_MIN (礁溪/羅東/瑞芳 are
  //    66/76/32 minutes) yet carry heavy weekend leisure search demand.
  //  * 臺北→臺東 clears the duration bar but runs only 22 direct services, just under
  //    TRA_MIN_SERVICES — the threshold is a proxy for "is there a timetable to show",
  //    and 22 services is plenty.
  //  * THSR is not threshold-expanded at all, so every OD outside the eight seeds was
  //    missing — including the *return* leg of routes that already had a page, which
  //    is a distinct query ("台中到台北高鐵") with its own timetable and no page.
  { transport: 'train', from: S.taipei,    to: S.taitung },
  { transport: 'train', from: S.taipei,    to: S.jiaoxi },
  { transport: 'train', from: S.taipei,    to: S.luodong },
  { transport: 'train', from: S.taipei,    to: S.ruifang },
  { transport: 'train', from: S.taichung,  to: S.tainan },
  { transport: 'train', from: S.tainan,    to: S.kaohsiung },
  { transport: 'hsr',   from: S.hsrZuoying,  to: S.hsrTaipei },
  { transport: 'hsr',   from: S.hsrTaichung, to: S.hsrTaipei },
  { transport: 'hsr',   from: S.hsrTaipei,   to: S.hsrChiayi },
  { transport: 'hsr',   from: S.hsrTaipei,   to: S.hsrTaoyuan },

  // --- Backlog batch (2026-08) ------------------------------------------
  // The 20 pairs worked out in seo-audit-docs/ROUTE_PAGE_BACKLOG.md §3, in that
  // document's order. Ranking is editorial with the data as evidence, not by raw
  // service count: the busiest ODs in the dataset are commuter hops nobody looks up
  // (板橋→臺北 175 services over 8 minutes), and the service count is used only to
  // confirm there are enough departures to fill a timetable.

  // A. THSR return legs and missing city pairs — the mode with the thinnest coverage,
  //    and a return leg is a distinct query with its own timetable, not a duplicate.
  { transport: 'hsr',   from: S.hsrTainan,   to: S.hsrTaipei },
  { transport: 'hsr',   from: S.hsrTaichung, to: S.hsrNangang },
  { transport: 'hsr',   from: S.hsrZuoying,  to: S.hsrTaichung },
  { transport: 'hsr',   from: S.hsrBanqiao,  to: S.hsrZuoying },
  { transport: 'hsr',   from: S.hsrTaichung, to: S.hsrTainan },
  { transport: 'hsr',   from: S.hsrHsinchu,  to: S.hsrTaipei },
  { transport: 'hsr',   from: S.hsrChiayi,   to: S.hsrTaipei },
  { transport: 'hsr',   from: S.hsrTaoyuan,  to: S.hsrZuoying },

  // B. THSR mid-corridor and the newer stations — fewer services, far less competition.
  { transport: 'hsr',   from: S.hsrHsinchu,  to: S.hsrTaichung },
  { transport: 'hsr',   from: S.hsrChiayi,   to: S.hsrZuoying },
  { transport: 'hsr',   from: S.hsrTaipei,   to: S.hsrMiaoli },

  // C. TRA east coast and leisure runs.
  { transport: 'train', from: S.luodong,   to: S.taipei },
  { transport: 'train', from: S.songshan,  to: S.yilan },
  { transport: 'train', from: S.hualien,   to: S.yilan },
  { transport: 'train', from: S.taipei,    to: S.fulong },
  { transport: 'train', from: S.taitung,   to: S.taipei },

  // D. TRA west coast and the South-link line.
  { transport: 'train', from: S.chiayi,    to: S.kaohsiung },
  { transport: 'train', from: S.taipei,    to: S.keelung },
  { transport: 'train', from: S.taipei,    to: S.miaoli },
  { transport: 'train', from: S.kaohsiung, to: S.taitung },

  // --- Backlog batch 3 (2026-08) ----------------------------------------
  // seo-audit-docs/ROUTE_PAGE_BACKLOG.md §4, in that document's order. After batch 2
  // the largest remaining gap was the *return leg of the pages just built* — 臺北→桃園
  // had a page and 桃園→臺北 did not, though it is a separate query with its own
  // timetable — plus the THSR 嘉義 / 新竹 mid-corridor pairs. No new stations needed.

  // A. THSR return legs and trunk-line city pairs.
  { transport: 'hsr',   from: S.hsrZuoying,  to: S.hsrNangang },
  { transport: 'hsr',   from: S.hsrZuoying,  to: S.hsrBanqiao },
  { transport: 'hsr',   from: S.hsrTainan,   to: S.hsrTaichung },
  { transport: 'hsr',   from: S.hsrTaoyuan,  to: S.hsrTaipei },
  { transport: 'hsr',   from: S.hsrTaichung, to: S.hsrTaoyuan },
  { transport: 'hsr',   from: S.hsrNangang,  to: S.hsrTainan },
  { transport: 'hsr',   from: S.hsrTainan,   to: S.hsrZuoying },
  { transport: 'hsr',   from: S.hsrZuoying,  to: S.hsrTainan },

  // B. THSR 嘉義 / 新竹 mid-corridor.
  { transport: 'hsr',   from: S.hsrTaichung, to: S.hsrChiayi },
  { transport: 'hsr',   from: S.hsrChiayi,   to: S.hsrTainan },
  { transport: 'hsr',   from: S.hsrHsinchu,  to: S.hsrZuoying },
  { transport: 'hsr',   from: S.hsrBanqiao,  to: S.hsrChiayi },

  // C. TRA east-coast and leisure return legs.
  { transport: 'train', from: S.keelung,   to: S.taipei },
  { transport: 'train', from: S.yilan,     to: S.taipei },
  { transport: 'train', from: S.yilan,     to: S.hualien },
  { transport: 'train', from: S.ruifang,   to: S.taipei },
  { transport: 'train', from: S.jiaoxi,    to: S.taipei },

  // D. TRA west coast and remaining return legs.
  { transport: 'train', from: S.kaohsiung, to: S.chiayi },
  { transport: 'train', from: S.songshan,  to: S.ruifang },
  { transport: 'train', from: S.tainan,    to: S.taichung },

  // --- Backlog batch 4 (2026-08) ----------------------------------------
  // seo-audit-docs/ROUTE_PAGE_BACKLOG.md §5, in that document's order, and the last
  // batch chosen from the data. Everything here is THSR: of the ~1030 ODs still
  // without a page, the TRA remainder is only commuter hops (板橋→臺北 carries 175
  // services over 8 minutes) and branch-line halts too thin to fill a timetable —
  // expanding into either produces exactly the scaled content Google discounts.
  // THSR still had two real gaps: the 臺南 / 嘉義 trunk-line city pairs, and 彰化 /
  // 雲林 / 苗栗, which had no page at all despite being genuine intercity trips.
  // After this, route-page growth should be driven by Search Console queries.

  // A. 臺南 and 嘉義 trunk-line city pairs.
  { transport: 'hsr',   from: S.hsrTainan,   to: S.hsrNangang },
  { transport: 'hsr',   from: S.hsrBanqiao,  to: S.hsrTainan },
  { transport: 'hsr',   from: S.hsrTainan,   to: S.hsrBanqiao },
  { transport: 'hsr',   from: S.hsrTaoyuan,  to: S.hsrTainan },
  { transport: 'hsr',   from: S.hsrTainan,   to: S.hsrTaoyuan },
  { transport: 'hsr',   from: S.hsrNangang,  to: S.hsrChiayi },
  { transport: 'hsr',   from: S.hsrChiayi,   to: S.hsrNangang },
  { transport: 'hsr',   from: S.hsrZuoying,  to: S.hsrTaoyuan },

  // B. Completing the 嘉義 / 新竹 mid-corridor.
  { transport: 'hsr',   from: S.hsrChiayi,   to: S.hsrTaichung },
  { transport: 'hsr',   from: S.hsrTainan,   to: S.hsrChiayi },
  { transport: 'hsr',   from: S.hsrZuoying,  to: S.hsrChiayi },
  { transport: 'hsr',   from: S.hsrTaoyuan,  to: S.hsrChiayi },
  { transport: 'hsr',   from: S.hsrHsinchu,  to: S.hsrTainan },
  { transport: 'hsr',   from: S.hsrChiayi,   to: S.hsrBanqiao },

  // C. 彰化 / 雲林 / 苗栗 — the newer stations, which had no coverage at all. The
  //    thinnest service counts on the line (23–29 direct trains), but real intercity
  //    journeys (臺北→彰化 is 64 minutes) against correspondingly thin competition.
  { transport: 'hsr',   from: S.hsrTaipei,   to: S.hsrChanghua },
  { transport: 'hsr',   from: S.hsrChanghua, to: S.hsrTaipei },
  { transport: 'hsr',   from: S.hsrTaipei,   to: S.hsrYunlin },
  { transport: 'hsr',   from: S.hsrYunlin,   to: S.hsrTaipei },
  { transport: 'hsr',   from: S.hsrNangang,  to: S.hsrChanghua },
  { transport: 'hsr',   from: S.hsrBanqiao,  to: S.hsrMiaoli },

  // --- Search Console batch (2026-10) -----------------------------------
  // The first pages chosen from real query data (seo-audit-docs/GSC_ANALYSIS_2026-10-14.md):
  // the return legs of the two best-performing pages. 板橋→臺中 and 桃園→嘉義 rank #1
  // and #3 on the site, while 「台中到板橋高鐵」 (~490 impressions) and 「嘉義到桃園高鐵」
  // (~320) had no page to land on.
  { transport: 'hsr',   from: S.hsrTaichung, to: S.hsrBanqiao },
  { transport: 'hsr',   from: S.hsrChiayi,   to: S.hsrTaoyuan },
];

// --- Homepage featured routes ------------------------------------------------
// Linked from the homepage footer (App.tsx, via the generated indexableRoutes.ts)
// and from the raw-HTML <noscript> block in index.html. The homepage is the URL
// Google re-crawls most, and before this it linked to no route page at all — only
// to the hubs, which themselves linked 8 routes each. Chosen from Search Console
// (seo-audit-docs/GSC_ANALYSIS_2026-10-14.md): the highest-demand trunk routes that
// were still "Discovered – currently not indexed", plus the best performers. Every
// entry must exist in ROUTES; main() fails the build if one does not.
const FEATURED_ROUTES = [
  ['hsr', S.hsrTaipei, S.hsrZuoying],
  ['hsr', S.hsrTaipei, S.hsrTaichung],
  ['hsr', S.hsrTaipei, S.hsrTainan],
  ['hsr', S.hsrZuoying, S.hsrTaipei],
  ['hsr', S.hsrTaichung, S.hsrTaipei],
  ['hsr', S.hsrNangang, S.hsrZuoying],
  ['hsr', S.hsrTaipei, S.hsrHsinchu],
  ['hsr', S.hsrTaichung, S.hsrZuoying],
  ['hsr', S.hsrBanqiao, S.hsrTaichung],
  ['hsr', S.hsrTaichung, S.hsrBanqiao],
  ['hsr', S.hsrTaoyuan, S.hsrChiayi],
  ['hsr', S.hsrChiayi, S.hsrTaoyuan],
  ['train', S.taipei, S.kaohsiung],
  ['train', S.taipei, S.hualien],
  ['train', S.taipei, S.taichung],
  ['train', S.taipei, S.taitung],
  ['train', S.taipei, S.yilan],
  ['train', S.taipei, S.tainan],
  ['train', S.hualien, S.taitung],
  ['train', S.taichung, S.kaohsiung],
].map(([transport, from, to]) => ({ transport, from, to }));

// --- Section hub pages -----------------------------------------------------
// Six indexable landing pages, one per top-level function (the app's six tabs). A new
// tab needs an entry here, or search engines and AI crawlers — which do not run the
// SPA — never learn the feature exists: 公車 and 單車 shipped without one. These are the
// canonical targets Google can promote as sitelinks ("快速連結") under the
// homepage result: each has a distinct clean URL, a unique <title>/<h1>
// matching the label we link to it with, and real supporting content. The
// homepage footer links to them with the same anchor text, and index.html
// declares them as SiteNavigationElement — Google decides whether to render
// sitelinks, this just gives it a clean structure to draw them from.
const HUBS = [
  {
    slug: 'tra', appQuery: 'train', role: 'train',
    accent: '#2563eb', accentSoft: '#eff6ff', accentText: '#1e40af', shadow: 'rgba(37,99,235,.5)',
    zh: {
      nav: '台鐵時刻查詢',
      title: '台鐵時刻查詢｜列車時刻表、票價與誤點即時查詢',
      desc: '免費查詢台鐵列車時刻表：起訖站當日與未來班次、車種、停靠站、票價，以及 TDX 即時誤點。',
      lead: '免費查詢台鐵（TRA）列車時刻表：輸入起訖站即可看到當日與未來班次、車種、停靠站、票價，以及來自 TDX LiveBoard 的即時誤點分鐘數。',
      bullets: ['自強、莒光、區間車全車種班次與到離時間', '各站停靠順序與轉乘捷運提示', '即時誤點（綠色準點 / 紅色誤點 X 分）', '常用班次加入最愛、開啟發車提醒'],
    },
    en: {
      nav: 'TRA Timetable',
      title: 'TRA Timetable Search | Taiwan Railway Times, Fares & Delays',
      desc: 'Free Taiwan Railway timetable search: trains, types, stops, fares and live delay minutes for any origin and destination, from the official TDX open data.',
      lead: 'Free Taiwan Railway (TRA) timetable search: pick an origin and destination to see today and upcoming trains, train types, stops, fares and live delay minutes from TDX LiveBoard.',
      bullets: ['All train types (Tze-Chiang, Chu-Kuang, Local) with arrival/departure times', 'Full stopping pattern and metro transfer hints', 'Live delay minutes', 'Save favourite trains and set departure reminders'],
    },
  },
  {
    slug: 'thsr', appQuery: 'hsr', role: 'hsr',
    accent: '#ea580c', accentSoft: '#fff7ed', accentText: '#9a3412', shadow: 'rgba(234,88,12,.5)',
    zh: {
      nav: '高鐵時刻查詢',
      title: '高鐵時刻查詢｜時刻表、票價與自由座即時查詢',
      desc: '免費查詢台灣高鐵時刻表：南港到左營全線班次、行車時間、停靠站，以及標準座、商務座、自由座官方票價。',
      lead: '免費查詢台灣高鐵（THSR）時刻表：南港到左營全線班次、行車時間、停靠站，以及來自 TDX 的標準座、商務座、自由座官方票價。',
      bullets: ['南港～左營全線直達與各站停班次', '標準車廂、商務車廂、自由座全票價', '各站到離時間與行車時間', '一鍵開啟 T-EX 訂票'],
    },
    en: {
      nav: 'THSR Timetable',
      title: 'THSR Timetable Search | Taiwan High Speed Rail Times & Fares',
      desc: 'Free Taiwan High Speed Rail timetable search: every Nangang–Zuoying service with journey times, stops and official standard, business and non-reserved fares.',
      lead: 'Free Taiwan High Speed Rail (THSR) timetable search: every service from Nangang to Zuoying with journey times, stops, and official standard / business / non-reserved fares from TDX.',
      bullets: ['Full Nangang–Zuoying line, direct and all-stop services', 'Standard, business and non-reserved seat fares', 'Per-station arrival and departure times', 'Open T-EX booking in one tap'],
    },
  },
  {
    slug: 'metro', appQuery: 'metro', role: 'metro',
    accent: '#0891b2', accentSoft: '#ecfeff', accentText: '#155e75', shadow: 'rgba(8,145,178,.5)',
    zh: {
      nav: '捷運即時查詢',
      title: '捷運即時查詢｜台北、桃園、台中、高雄捷運票價與車程',
      desc: '一次查詢全台 7 個捷運與輕軌系統的站到站票價、行車時間與換乘資訊：台北、新北、桃園、台中、高雄捷運與輕軌。',
      lead: '一次查詢全台 7 個捷運與輕軌系統（台北、新北、桃園、台中、高雄捷運與高雄、淡海輕軌）的站到站票價、行車時間與換乘資訊。',
      bullets: ['台北 / 新北 / 桃園 / 台中 / 高雄捷運 + 高雄 / 淡海輕軌', '站到站票價與預估行車時間', '跨線行程接續站到站行程規劃', '即時到站看板（LiveBoard）'],
    },
    en: {
      nav: 'Metro Live Search',
      title: 'Metro Live Search | Taipei, Taoyuan, Taichung & Kaohsiung MRT',
      desc: 'Search all 7 Taiwan metro and light-rail systems for station-to-station fares, travel times and transfers: Taipei, New Taipei, Taoyuan, Taichung, Kaohsiung.',
      lead: 'Search all 7 Taiwan metro and light-rail systems (Taipei, New Taipei, Taoyuan, Taichung, Kaohsiung MRT plus Kaohsiung and Danhai LRT) for station-to-station fares, travel times and transfers.',
      bullets: ['Taipei / New Taipei / Taoyuan / Taichung / Kaohsiung MRT + LRT', 'Station-to-station fares and estimated travel time', 'Cross-line trips hand off to journey planning', 'Live arrival board (LiveBoard)'],
    },
  },
  // 公車. Every statement must stay true of BusSearch.tsx / busEta.ts: five cities, a
  // weekly stop/route snapshot, ETA polled every 60 s, whole minutes, TDX StopStatus
  // shown as-is. `role: 'bus'` adds the per-city counts computed from public/data/bus/.
  {
    slug: 'bus', appQuery: 'bus', role: 'bus',
    accent: '#7c3aed', accentSoft: '#f5f3ff', accentText: '#5b21b6', shadow: 'rgba(124,58,237,.5)',
    zh: {
      nav: '公車到站查詢',
      title: '公車到站查詢｜雙北、桃園、台中、高雄公車即時動態',
      desc: '免費查詢臺北、新北、桃園、臺中、高雄市區公車即時動態：附近站牌地圖、各路線預估到站時間與完整停靠站，資料來自交通部 TDX。',
      lead: '免費查詢臺北市、新北市、桃園市、臺中市、高雄市的市區公車即時動態：以地圖或列表顯示附近站牌，站牌頁列出每條經過路線的預估到站時間，路線頁列出去回程完整停靠站。到站時間來自交通部 TDX，每 60 秒更新一次。',
      bullets: ['地圖或列表查看附近站牌，同名站牌依行車方向分邊（例如「往北」）', '站牌頁：所有經過路線的預估到站時間，每 60 秒更新', '路線頁：去程、回程完整停靠站與各站到站時間', '路線鍵盤：紅、藍、綠、幹線等字首一鍵輸入', '常用站牌加入收藏，依到站時間排序'],
      faq: [
        ['支援哪些縣市的公車？', '目前支援臺北市、新北市、桃園市、臺中市與高雄市五個城市的市區公車。站牌與路線資料來自交通部 TDX，每週更新一次。'],
        ['公車到站時間多久更新一次？', '開著站牌頁或路線頁時每 60 秒更新一次，資料是交通部 TDX 的公車預估到站時間。到站時間以整數分鐘顯示，不到 1 分鐘顯示「進站中」。'],
        ['顯示「末班車已過」或「今日未營運」是什麼意思？', '這是 TDX 回報的站牌狀態，共有「末班車已過」、「今日未營運」與「交管不停靠」三種。尚未發車且 TDX 提供下一班時間的路線顯示「表定」時間，其餘查不到的顯示「無資料」，本站不會自行推估到站時間。'],
        ['查公車一定要開定位嗎？', '不用。允許定位時會直接顯示你附近的站牌；不開定位也可以用站名或路線名稱搜尋。'],
      ],
    },
    en: {
      nav: 'Bus Arrivals',
      title: 'Bus Arrival Times | Taipei, Taoyuan, Taichung & Kaohsiung',
      desc: 'Free live bus arrival times for Taipei, New Taipei, Taoyuan, Taichung and Kaohsiung city buses: nearby stops on a map, every route at a stop, full stop lists.',
      lead: 'Free live arrival times for city buses in Taipei, New Taipei, Taoyuan, Taichung and Kaohsiung: nearby stops on a map or list, every route serving a stop with its estimated arrival, and each route’s full stop list in both directions. Arrival times come from the Ministry of Transportation TDX open data and refresh every 60 seconds.',
      bullets: ['Nearby stops on a map or list, with same-named stops split by direction of travel', 'Stop page: estimated arrival for every route serving the stop, refreshed every 60 seconds', 'Route page: full stop list in both directions with arrival times', 'Route keypad with one-tap prefixes such as 紅 (Red), 藍 (Blue) and 幹線 (Trunk)', 'Save favourite stops, sorted by next arrival'],
      faq: [
        ['Which cities’ buses are covered?', 'City buses in Taipei, New Taipei, Taoyuan, Taichung and Kaohsiung. Stop and route data comes from the Ministry of Transportation TDX platform and is refreshed weekly.'],
        ['How often do bus arrival times update?', 'Every 60 seconds while a stop or route page is open. The figures are TDX estimated arrival times, shown in whole minutes; under one minute reads “Arriving”.'],
        ['What do “Last bus left” and “No service today” mean?', 'They are stop statuses reported by TDX: “Last bus left”, “No service today” and “Not stopping” (skipped for traffic control). A bus that has not set off yet shows its scheduled time (“Sched.”) when TDX provides one; anything else shows “No data”. The site never estimates an arrival time itself.'],
        ['Do I need to share my location?', 'No. With location allowed the nearest stops appear straight away; without it you can search by stop name or route name.'],
      ],
    },
  },
  // 單車. YouBike data is NOT TDX — it is the operator's own nationwide station feed,
  // with data.taipei as a Taipei-only backup (src/lib/youbikeFeed.ts) — so this hub
  // carries its own citation and footer source. No dock or bike totals here: there is
  // no committed YouBike dataset to count, and a figure typed by hand would be invented.
  {
    slug: 'youbike', appQuery: 'bike', role: 'bike',
    accent: '#ea580c', accentSoft: '#fff7ed', accentText: '#9a3412', shadow: 'rgba(234,88,12,.5)',
    citation: 'https://www.youbike.com.tw/',
    footerSource: {
      url: 'https://www.youbike.com.tw/',
      zhPrefix: '資料來源：', zh: 'YouBike 微笑單車官方站點資料',
      enPrefix: 'Data source: ', en: 'YouBike official station data',
    },
    zh: {
      nav: 'YouBike 站點查詢',
      title: 'YouBike 站點查詢｜即時可借車輛與可還空位地圖',
      desc: '免費查詢全台 14 個 YouBike 營運區的站點：地圖顯示附近即時可借車輛與可還空位，可切換借車／還車、搜尋站名並收藏常用站。',
      lead: '免費查詢全台 14 個 YouBike 微笑單車營運區的站點：地圖或列表顯示離你最近的站，以及每站即時可借車輛與可還空位。資料來自 YouBike 官方的全國站點資料，每 60 秒更新一次。',
      bullets: ['地圖或列表查看附近站點與距離', '借車／還車模式：圖釘直接顯示可借車輛或可還空位', '搜尋全台站名與地址，依距離遠近排序', '顯示一般車與電輔車（YouBike 2.0E）各幾輛', '常用站加入收藏；暫停營運的站會標示，不顯示成 0 輛'],
      faq: [
        ['YouBike 站點資料多久更新一次？', '每 60 秒更新一次。資料來自 YouBike 微笑單車官方的全國站點資料，頁面上會標示資料時間。'],
        ['支援哪些縣市的 YouBike？', '全台 14 個 YouBike 營運區：臺北市、新北市、桃園市、新竹市、新竹縣、新竹科學園區、苗栗縣、臺中市、嘉義市、嘉義縣、臺南市、高雄市、屏東縣、臺東縣。'],
        ['可以查還車空位嗎？', '可以。切換到「還車」模式後，地圖圖釘與列表會改為顯示每站的可還空位數。'],
        ['官方資料連不上時會顯示什麼？', '先顯示最近 15 分鐘內取得的資料並標示時間；仍無法取得時改用臺北市資料大平臺的資料，此時只有臺北市的站點，頁面會註明。兩者都失敗就不顯示數字，本站不會顯示推估的車輛數。'],
      ],
    },
    en: {
      nav: 'YouBike Stations',
      title: 'YouBike Station Map | Live Bikes & Empty Docks in Taiwan',
      desc: 'Free YouBike station finder for all 14 operating areas in Taiwan: live bikes and empty docks near you on a map, rent or return modes, search and favourites.',
      lead: 'Free YouBike station finder for all 14 operating areas in Taiwan: the stations nearest to you on a map or list, with live bikes available and empty docks at each. Data comes from YouBike’s own nationwide station feed and refreshes every 60 seconds.',
      bullets: ['Nearby stations on a map or list, with distance', 'Rent / return modes: pins show bikes available or empty docks', 'Search station names and addresses across Taiwan, ranked by distance', 'Regular and electric-assist (YouBike 2.0E) bikes counted separately', 'Save favourite stations; a suspended station is labelled, not shown as 0 bikes'],
      faq: [
        ['How often does YouBike station data update?', 'Every 60 seconds. The data comes from YouBike’s own nationwide station feed, and the page shows the time of the reading.'],
        ['Which areas are covered?', 'All 14 YouBike operating areas: Taipei City, New Taipei City, Taoyuan City, Hsinchu City, Hsinchu County, Hsinchu Science Park, Miaoli County, Taichung City, Chiayi City, Chiayi County, Tainan City, Kaohsiung City, Pingtung County and Taitung County.'],
        ['Can I check empty docks for returning a bike?', 'Yes. Switch to return mode and the map pins and the list show each station’s empty docks instead of bikes.'],
        ['What happens when the official feed is unreachable?', 'The last reading from the past 15 minutes is shown with its time. If that is also unavailable, the Taipei City open-data feed is used, which covers Taipei City only, and the page says so. If both fail no figures are shown; the site never displays estimated bike counts.'],
      ],
    },
  },
  {
    slug: 'journey', appQuery: 'plan', role: 'journey',
    accent: '#059669', accentSoft: '#ecfdf5', accentText: '#065f46', shadow: 'rgba(5,150,105,.5)',
    zh: {
      nav: '行程路線查詢',
      title: '行程路線查詢｜門到門轉乘規劃與 YouBike 接駁',
      desc: '輸入任意起點與終點，規劃結合台鐵、高鐵、捷運、公車與 YouBike 的門到門轉乘路線，含每段步行與轉乘時間。',
      lead: '輸入任意起點與終點（車站或地名），規劃結合台鐵、高鐵、捷運、公車與 YouBike 的門到門轉乘路線，含每段步行、搭乘與轉乘時間。',
      bullets: ['以地名或車站規劃任意兩點行程', '整合鐵路、捷運、公車與 YouBike 接駁', '逐段步行、搭乘、轉乘時間與路線', '最近單車站點建議'],
    },
    en: {
      nav: 'Journey Planner',
      title: 'Journey Planner | Door-to-Door Multimodal Routing & YouBike',
      desc: 'Plan a door-to-door route between any two places in Taiwan, combining TRA, THSR, metro, bus and YouBike, with per-leg walking, riding and transfer times.',
      lead: 'Enter any origin and destination (a station or a place name) to plan a door-to-door route combining TRA, THSR, metro, bus and YouBike, with per-leg walking, riding and transfer times.',
      bullets: ['Plan any two points by place name or station', 'Combines rail, metro, bus and YouBike legs', 'Per-leg walking, riding and transfer times', 'Nearest bike-share station suggestions'],
    },
  },
];

// --- Data loading + stats --------------------------------------------------
function loadJson(file) {
  try { return JSON.parse(readFileSync(join(DATA_ROOT, file), 'utf8')); }
  catch (e) { console.warn(`  ! could not read ${file}: ${e.message}`); return null; }
}

/**
 * Data-as-of date, taken from the dataset itself rather than from the build clock.
 * `SITEMAP_LASTMOD` is a *page* modification date, which is legitimately build time;
 * using it to describe the data would overstate freshness, because the refresh
 * workflow runs every four days while a build can happen at any time.
 */
const isoDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

const thsrTimetable = loadJson('thsr-timetable.json') || [];
const thsrFares = loadJson('thsr-fares.json') || [];
const traTimetableRaw = loadJson('tra-timetable.json');
const traTimetable = (traTimetableRaw && traTimetableRaw.TrainTimetables) || [];

const traStations = (loadJson('tra-stations.json') || {}).Stations || [];

// 公車 hub: routes and 站位 per city, counted from the committed snapshot the 公車 tab
// itself loads (public/data/bus/<City>.json), dated by that file's own TDX `updated`.
// A city whose file is missing or unreadable is left out — never filled with a figure.
// No grand total: 臺北 and 新北 routes cross the boundary, so the same physical stop
// can appear in both files and a sum would double-count it.
const BUS_HUB_CITIES = [
  ['Taipei', '臺北市', 'Taipei'],
  ['NewTaipei', '新北市', 'New Taipei'],
  ['Taoyuan', '桃園市', 'Taoyuan'],
  ['Taichung', '臺中市', 'Taichung'],
  ['Kaohsiung', '高雄市', 'Kaohsiung'],
];
const busCityStats = BUS_HUB_CITIES.map(([code, zh, en]) => {
  const file = loadJson(`bus/${code}.json`);
  const asOf = isoDate(file?.updated);
  if (!file || !Array.isArray(file.routes) || !Array.isArray(file.stations)) return null;
  if (!file.routes.length || !file.stations.length || !asOf) return null;
  return { zh, en, routes: file.routes.length, stations: file.stations.length, asOf };
}).filter(Boolean);

/**
 * Expand ROUTES_SEED with every hub-to-hub OD that clears the thresholds above.
 * Seed routes are always kept even when they fall short, so the pages that already
 * rank are never dropped by a threshold change.
 */
function buildTraRoutes(seed) {
  const byName = new Map(traStations.map((s) => [s.StationName?.Zh_tw, s]));
  const hubs = new Map();
  for (const name of TRA_HUB_STATION_NAMES) {
    const s = byName.get(name);
    if (!s?.StationName?.En) {
      console.warn(`  ! hub station not found in dataset, skipping: ${name}`);
      continue;
    }
    hubs.set(s.StationID, { id: s.StationID, zh: s.StationName.Zh_tw, en: s.StationName.En });
  }

  const stats = new Map();
  for (const entry of traTimetable) {
    const stops = (entry.StopTimes || []).filter((s) => hubs.has(s.StationID));
    for (let a = 0; a < stops.length; a += 1) {
      const dep = stops[a].DepartureTime || stops[a].ArrivalTime;
      if (!dep) continue;
      for (let b = a + 1; b < stops.length; b += 1) {
        const arr = stops[b].ArrivalTime || stops[b].DepartureTime;
        if (!arr) continue;
        let dur = toMin(arr) - toMin(dep);
        if (dur < 0) dur += 1440;
        const key = `${stops[a].StationID}>${stops[b].StationID}`;
        const cur = stats.get(key) || { count: 0, fastest: Infinity };
        cur.count += 1;
        if (dur < cur.fastest) cur.fastest = dur;
        stats.set(key, cur);
      }
    }
  }

  const routes = [...seed];
  const seen = new Set(seed.map((r) => `${r.transport}:${r.from.id}>${r.to.id}`));
  for (const [key, v] of stats) {
    if (v.count < TRA_MIN_SERVICES || v.fastest < TRA_MIN_FASTEST_MIN) continue;
    const [fromId, toId] = key.split('>');
    const dedupeKey = `train:${fromId}>${toId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    routes.push({ transport: 'train', from: hubs.get(fromId), to: hubs.get(toId) });
  }
  return routes;
}

const TRA_DATA_AS_OF = isoDate(traTimetableRaw?.UpdateTime) || SITEMAP_LASTMOD;
const THSR_DATA_AS_OF = isoDate(thsrTimetable[0]?.UpdateTime) || SITEMAP_LASTMOD;

const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };

// Needs toMin, so it is built after the helpers rather than beside ROUTES_SEED.
const ROUTES = buildTraRoutes(ROUTES_SEED);
const fmtDur = (m) => {
  if (!Number.isFinite(m)) return null;
  if (m < 60) return `${m} 分鐘`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} 小時 ${r} 分` : `${h} 小時`;
};
/** Compact per-row duration, e.g. "2h08" / "47m" — the wordy form is too wide in a table. */
const fmtDurCell = (m, isEnglish) => {
  if (!Number.isFinite(m)) return '—';
  const h = Math.floor(m / 60), r = m % 60;
  if (!h) return isEnglish ? `${r}m` : `${r} 分`;
  return isEnglish
    ? `${h}h${String(r).padStart(2, '0')}`
    : `${h} 時 ${String(r).padStart(2, '0')} 分`;
};
const fmtDurEn = (m) => {
  if (!Number.isFinite(m)) return null;
  if (m < 60) return `${m} minutes`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} hr ${r} min` : `${h} hr`;
};

const WEEKDAY_KEYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const WEEKEND_KEYS = ['Saturday', 'Sunday'];

const servesAny = (serviceDay, keys) =>
  !!serviceDay && keys.some((key) => Number(serviceDay[key]) > 0);

const hhmm = (m) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * Scan a timetable for direct services from→to.
 *
 * Returns the matched services themselves, with every aggregate derived from that
 * one list, so a headline figure can never disagree with the services behind it.
 *
 * `ServiceDay` in the weekly general timetable is a per-weekday flag set, so a
 * matching entry is not necessarily a *daily* departure. Counting every match as one
 * overstated frequency by folding weekend-only extras into the weekday figure —
 * hence the separate weekday / weekend counts.
 */
function scanTimetable(entries, getStops, getMeta, getServiceDay, fromId, toId) {
  const services = [];
  for (const entry of entries) {
    const stops = getStops(entry);
    if (!stops) continue;
    const ai = stops.findIndex((s) => s.StationID === fromId);
    if (ai < 0) continue;
    const bi = stops.findIndex((s, i) => i > ai && s.StationID === toId);
    if (bi < 0) continue;
    const dep = stops[ai].DepartureTime || stops[ai].ArrivalTime;
    const arr = stops[bi].ArrivalTime || stops[bi].DepartureTime;
    if (!dep || !arr) continue;
    let durationMin = toMin(arr) - toMin(dep);
    if (durationMin < 0) durationMin += 1440;
    const meta = getMeta ? getMeta(entry) : null;
    const serviceDay = getServiceDay ? getServiceDay(entry) : null;
    services.push({
      trainNo: meta?.trainNo ?? null,
      typeName: meta?.typeName ?? null,
      typeNameEn: meta?.typeNameEn ?? null,
      typeCode: meta?.typeCode ?? null,
      depMin: toMin(dep),
      dep: hhmm(toMin(dep)),
      arr: hhmm(toMin(arr)),
      durationMin,
      weekday: servesAny(serviceDay, WEEKDAY_KEYS),
      weekend: servesAny(serviceDay, WEEKEND_KEYS),
      stops: stops.slice(ai + 1, bi).map((s) => s.StationName?.Zh_tw).filter(Boolean),
    });
  }
  if (services.length === 0) return null;

  services.sort((a, b) => a.depMin - b.depMin);
  const fastestService = services.reduce(
    (best, s) => (s.durationMin < best.durationMin ? s : best),
    services[0],
  );

  return {
    services,
    fastest: fastestService.durationMin,
    weekdayCount: services.filter((s) => s.weekday).length,
    weekendCount: services.filter((s) => s.weekend).length,
    first: services[0].dep,
    last: services[services.length - 1].dep,
    stops: fastestService.stops,
    fastestType: fastestService.typeName,
  };
}

/**
 * TRA fares for one origin, keyed by TrainType code.
 *
 * The committed dataset is already direction-disambiguated by the refresh pipeline
 * (`pickShortestRouteFares`), so there is exactly one record per (destination, train
 * type). That rule is deliberately NOT re-implemented here — this runs under plain
 * node and cannot import the TypeScript module, and a second copy of a load-bearing
 * rule is worse than a loud failure. If the invariant is ever broken, fail the build.
 */
const _traFareCache = new Map();
function traFaresForOrigin(originId) {
  if (_traFareCache.has(originId)) return _traFareCache.get(originId);
  const rows = loadJson(join('tra-fares', `${originId}.json`)) || [];
  const byDest = new Map();
  for (const row of rows) {
    const dest = String(row.DestinationStationID);
    const code = String(row.TrainType);
    const forDest = byDest.get(dest) ?? new Map();
    if (forDest.has(code)) {
      throw new Error(
        `tra-fares/${originId}.json is not direction-disambiguated: ` +
        `destination ${dest} has several records for train type ${code}. ` +
        `Re-run the data refresh so pickShortestRouteFares is applied.`,
      );
    }
    forDest.set(code, row);
    byDest.set(dest, forDest);
  }
  _traFareCache.set(originId, byDest);
  return byDest;
}

/** Strip the parenthetical rolling-stock detail TDX appends, e.g. 自強(3000)(EMU3000 型電車) → 自強. */
const baseTypeName = (name) =>
  String(name ?? '').replace(/[（(][^）)]*[）)]/g, '').replace(/\s+/g, ' ').trim();

/**
 * Full adult fares for the train types that actually run this OD, grouped by price.
 *
 * TRA prices by fare class, not by rolling stock, so 太魯閣 / 普悠瑪 / 自強 share one
 * price. Grouping keeps the row count at the number of distinct prices (typically
 * three) instead of listing the same figure once per variant. Label order follows
 * first appearance in the departure-sorted timetable, so output is deterministic.
 */
function traFaresForRoute(originId, destId, services) {
  const byDest = traFaresForOrigin(originId);
  const forDest = byDest.get(String(destId));
  if (!forDest) return [];

  const byPrice = new Map();
  for (const s of services) {
    if (!s.typeCode) continue;
    const row = forDest.get(String(s.typeCode));
    if (!row) continue;
    const price = row.Fares?.find((f) => f.FareClass === 1 && f.CabinClass === 1)?.Price
      ?? row.Fares?.find((f) => f.FareClass === 1)?.Price;
    if (!price) continue;
    const group = byPrice.get(price) ?? { price, labels: [], labelsEn: [] };
    const label = baseTypeName(s.typeName);
    const labelEn = baseTypeName(s.typeNameEn);
    if (label && !group.labels.includes(label)) group.labels.push(label);
    if (labelEn && !group.labelsEn.includes(labelEn)) group.labelsEn.push(labelEn);
    byPrice.set(price, group);
  }
  return [...byPrice.values()].sort((a, b) => b.price - a.price);
}

function thsrFare(fromId, toId) {
  const row = thsrFares.find((f) =>
    (f.OriginStationID === fromId && f.DestinationStationID === toId) ||
    (f.OriginStationID === toId && f.DestinationStationID === fromId));
  if (!row) return null;
  const pick = (cabin) => row.Fares.find((x) => x.FareClass === 1 && x.CabinClass === cabin)?.Price ?? null;
  // CabinClass 1=標準座 Standard, 2=商務座 Business, 3=自由座 Non-reserved (verified vs known fares)
  return { standard: pick(1), business: pick(2), nonReserved: pick(3) };
}

function statsFor(r) {
  if (r.transport === 'hsr') {
    const s = scanTimetable(
      thsrTimetable,
      (e) => e.GeneralTimetable?.StopTimes,
      // THSR runs a single service class, so there is no per-train type to show.
      (e) => ({ trainNo: e.GeneralTimetable?.GeneralTrainInfo?.TrainNo ?? null, typeName: null, typeNameEn: null }),
      (e) => e.GeneralTimetable?.ServiceDay,
      r.from.id, r.to.id,
    );
    return s ? { ...s, fare: thsrFare(r.from.id, r.to.id) } : null;
  }
  // TRA fares ARE published (see traFaresForRoute below). The dataset carries one
  // record per direction round the island and the consumer used to keep the long-way
  // record — which is where the "Taipei→Taichung listed at 711 km" figure came from.
  // That is disambiguated at the data layer now, and the resulting prices were checked
  // against the operator's published tariff (Taipei→Kaohsiung NT$994, Taipei→Taitung
  // NT$936, Taipei→Hualien NT$583 after the 2025-06-23 revision).
  const tra = scanTimetable(
    traTimetable,
    (e) => e.StopTimes,
    (e) => ({
      trainNo: e.TrainInfo?.TrainNo ?? null,
      typeName: e.TrainInfo?.TrainTypeName?.Zh_tw ?? null,
      typeNameEn: e.TrainInfo?.TrainTypeName?.En ?? null,
      // Joins to ODFare.TrainType — see traFaresForRoute.
      typeCode: e.TrainInfo?.TrainTypeCode ?? null,
    }),
    (e) => e.ServiceDay,
    r.from.id, r.to.id,
  );
  if (!tra) return null;
  return { ...tra, traFares: traFaresForRoute(r.from.id, r.to.id, tra.services) };
}

// --- SERP metadata budgets -------------------------------------------------
// Google truncates the title link and the snippet by *pixel* width, not character
// count, so one budget cannot serve both locales: a CJK glyph is about twice the
// width of a Latin one. These are the character equivalents of the same width.
// Overflow is not free extra keywords — it is content the searcher never sees, and
// an over-long description makes Google likelier to discard it and synthesise its
// own snippet from the page body instead.
const MAX_TITLE = { zh: 34, en: 62 };
const MAX_DESCRIPTION = { zh: 84, en: 158 };

// Collected across the whole run so one build reports every offending page, rather
// than dying on the first. Checked in main() before anything is written.
const metaBudgetViolations = [];

function recordMetaBudget(pathname, title, description, isEnglish) {
  const locale = isEnglish ? 'en' : 'zh';
  if ([...title].length > MAX_TITLE[locale]) {
    metaBudgetViolations.push(
      `${pathname} title is ${[...title].length} chars, over the ${locale} budget of ${MAX_TITLE[locale]}: ${title}`,
    );
  }
  if ([...description].length > MAX_DESCRIPTION[locale]) {
    metaBudgetViolations.push(
      `${pathname} meta description is ${[...description].length} chars, over the ${locale} budget of ${MAX_DESCRIPTION[locale]}: ${description}`,
    );
  }
}

/** FNV-1a, 32-bit: a stable, well-spread order for tie-breaking — not for security. */
const hashString = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
};
const slug = (en) => en.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Station names carrying their search alias (see `aka` in the station catalogue).
const titleNameZh = (st) => (st.akaInTitle ? `${st.zh}（${st.aka}）` : st.zh);
const titleNameEn = (st) => (st.akaInTitle && st.akaEn ? `${st.en} (${st.akaEn})` : st.en);
const bodyStationZh = (st) => (st.aka ? `${st.zh}站（${st.aka}）` : `${st.zh}站`);
const bodyStationEn = (st) => (st.akaEn ? `${st.en} (${st.akaEn})` : st.en);

function pageFor(r, allRoutes, locale = 'zh') {
  const isEnglish = locale === 'en';
  const isHsr = r.transport === 'hsr';
  const transportLabel = isHsr ? '高鐵' : '台鐵';
  const transportLabelEn = isHsr ? 'THSR' : 'TRA';
  const slugPath = `${slug(r.from.en)}-to-${slug(r.to.en)}`;
  const basePathname = `/routes/${r.transport}/${slugPath}/`;
  const pathname = `${isEnglish ? '/en' : ''}${basePathname}`;
  const absoluteUrl = SITE + pathname;
  const zhUrl = SITE + basePathname;
  const enUrl = `${SITE}/en${basePathname}`;
  const appDeepLink = `${SITE}${isEnglish ? '/en/' : '/'}?transport=${r.transport}&fromId=${r.from.id}&toId=${r.to.id}`;

  const st = statsFor(r);
  const dataAsOf = isHsr ? THSR_DATA_AS_OF : TRA_DATA_AS_OF;
  const dur = st ? fmtDur(st.fastest) : null;
  const durEn = st ? fmtDurEn(st.fastest) : null;

  // Cheapest adult one-way fare, for the meta description. THSR quotes the standard
  // reserved seat; TRA groups fares by price (see traFaresForRoute) so the last group
  // is the cheapest train type that actually runs the OD.
  const fromFare = isHsr
    ? (st?.fare?.standard ?? null)
    : (st?.traFares?.length ? st.traFares[st.traFares.length - 1].price : null);

  // --- SERP-facing metadata --------------------------------------------------
  // The <title> and meta description are budgeted (see MAX_TITLE / MAX_DESCRIPTION):
  // anything past the budget is cut by Google rather than shown, so the tail is not
  // "extra keywords", it is content the searcher never sees. Two rules follow:
  //   1. Each locale's metadata is written in that locale only. The zh page used to
  //      append a full English restatement, which spent ~half the zh budget repeating
  //      what /en/ already targets and pushed the real figures out of the snippet.
  //   2. The numbers come first. A route snippet competes against the operator's own
  //      result, and the only thing it can offer above the fold is the answer.
  // The long-form prose still ships — it moved to `intro`, the visible lead paragraph,
  // which has no length budget at all.
  const title = isEnglish
    ? `${titleNameEn(r.from)} to ${titleNameEn(r.to)} ${transportLabelEn} Timetable & Fares`
    : `${titleNameZh(r.from)}到${titleNameZh(r.to)}${transportLabel}時刻表、票價與班次查詢`;
  const description = isEnglish
    ? (st
        ? `${transportLabelEn} ${r.from.en} to ${r.to.en}: fastest ${durEn}, ${st.weekdayCount} weekday / ${st.weekendCount} weekend direct trains, ${st.first}–${st.last}${fromFare ? `, from NT$${fromFare}` : ''}. Stops, fares and live delays.`
        : `${transportLabelEn} trains from ${r.from.en} to ${r.to.en}: timetable, fares, stops and live delays.`)
    : (st
        ? `${r.from.zh}到${r.to.zh}${transportLabel}最快約 ${dur}，平日 ${st.weekdayCount} 班、假日 ${st.weekendCount} 班直達，${st.first}–${st.last}${fromFare ? `，全票 NT$${fromFare} 起` : ''}。附停靠站、車種與即時誤點。`
        : `${r.from.zh}到${r.to.zh}的${transportLabel}班次、票價、停靠站與即時誤點查詢。`);
  recordMetaBudget(pathname, title, description, isEnglish);

  // Visible lead paragraph. Deliberately longer and more conversational than the meta
  // description — this one is read by a person who already clicked.
  const intro = isEnglish
    ? `Check ${transportLabelEn} trains from ${bodyStationEn(r.from)} to ${bodyStationEn(r.to)}, including the full timetable, fares, stopping patterns and delays.${st ? ` The fastest direct journey is about ${durEn}, with about ${st.weekdayCount} direct trains on weekdays and ${st.weekendCount} at weekends; first departure ${st.first}, last departure ${st.last}.` : ''}`
    : `${bodyStationZh(r.from)}到${bodyStationZh(r.to)}的${transportLabel}班次、票價、停靠站與誤點即時查詢。${st ? `最快約 ${dur}、平日約 ${st.weekdayCount} 班・假日約 ${st.weekendCount} 班直達、首班 ${st.first} 末班 ${st.last}。` : ''}Real-time ${transportLabelEn} timetable, fares and delays from ${r.from.en} to ${r.to.en}.`;

  const jsonLdTravel = {
    '@context': 'https://schema.org',
    '@type': 'TravelAction',
    agent: { '@type': 'Organization', name: transportLabelEn },
    fromLocation: { '@type': 'TrainStation', name: isEnglish ? r.from.en : r.from.zh, identifier: r.from.id },
    toLocation:   { '@type': 'TrainStation', name: isEnglish ? r.to.en : r.to.zh, identifier: r.to.id },
    description,
    url: absoluteUrl,
  };
  const jsonLdWebPage = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    '@id': `${absoluteUrl}#webpage`,
    url: absoluteUrl,
    name: title,
    description,
    inLanguage: isEnglish ? 'en' : 'zh-Hant-TW',
    dateModified: SITEMAP_LASTMOD,
    isPartOf: { '@type': 'WebSite', '@id': `${SITE}/#website`, url: `${SITE}/` },
    publisher: publisherNode,
    citation: TDX_SOURCE,
    mainEntity: jsonLdTravel,
  };
  const breadcrumb = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: isEnglish ? 'Home' : '首頁', item: `${SITE}${isEnglish ? '/en/' : '/'}` },
      { '@type': 'ListItem', position: 2, name: isEnglish ? transportLabelEn : transportLabel, item: `${SITE}${isEnglish ? '/en/' : '/'}?transport=${r.transport}` },
      { '@type': 'ListItem', position: 3, name: `${isEnglish ? r.from.en : r.from.zh} → ${isEnglish ? r.to.en : r.to.zh}`, item: absoluteUrl },
    ],
  };

  // --- Build FAQ (visible + JSON-LD) from real numbers ---
  const faqs = [];
  if (st) {
    faqs.push({
      q: isEnglish
        ? `How long is the ${transportLabelEn} trip from ${r.from.en} to ${r.to.en}?`
        : `${r.from.zh}到${r.to.zh}的${transportLabel}車程要多久？`,
      a: isEnglish
        ? `The fastest direct journey takes about ${durEn}. Actual travel time varies by service and number of stops; check the live results before travelling.`
        : `最快約 ${dur}${st.fastestType ? `（${st.fastestType}）` : ''}。實際時間依車種與停靠站數而異，請以即時查詢結果為準。`,
    });
    faqs.push({
      q: isEnglish
        ? `How many direct ${transportLabelEn} trains run from ${r.from.en} to ${r.to.en}?`
        : `${r.from.zh}到${r.to.zh}一天有幾班${transportLabel}？`,
      a: isEnglish
        ? `About ${st.weekdayCount} direct trains run on weekdays and ${st.weekendCount} at weekends. The first departs around ${st.first} and the last around ${st.last}.`
        : `平日約有 ${st.weekdayCount} 班直達車、週末假日約 ${st.weekendCount} 班，首班約 ${st.first} 發車、末班約 ${st.last} 發車。`,
    });
    if (isHsr && st.fare && st.fare.standard) {
      const f = st.fare;
      faqs.push({
        q: isEnglish
          ? `How much is the THSR fare from ${r.from.en} to ${r.to.en}?`
          : `${r.from.zh}到${r.to.zh}的高鐵票價多少？`,
        a: isEnglish
          ? `The adult one-way fare is NT$${f.standard} for a standard reserved seat${f.nonReserved ? `, NT$${f.nonReserved} for a non-reserved seat` : ''}${f.business ? `, and NT$${f.business} for business class` : ''}. Source: TDX THSR ODFare.`
          : `標準車廂全票 NT$${f.standard}${f.nonReserved ? `、自由座 NT$${f.nonReserved}` : ''}${f.business ? `、商務車廂 NT$${f.business}` : ''}（成人單程，資料來源 TDX 高鐵 ODFare）。`,
      });
    }
    if (!isHsr && st.traFares && st.traFares.length) {
      faqs.push({
        q: isEnglish
          ? `How much is the TRA fare from ${r.from.en} to ${r.to.en}?`
          : `${r.from.zh}到${r.to.zh}的台鐵票價多少？`,
        a: isEnglish
          ? `Adult one-way fares by train type: ${st.traFares.map((f) => `${f.labelsEn.join(' / ')} NT$${f.price}`).join(', ')}. Source: TDX TRA ODFare, ${dataAsOf}.`
          : `依車種的成人單程全票：${st.traFares.map((f) => `${f.labels.join('／')} NT$${f.price}`).join('、')}（資料來源 TDX 台鐵 ODFare，資料截至 ${dataAsOf}）。`,
      });
    }
    if (st.stops && st.stops.length) {
      faqs.push({
        q: isEnglish
          ? `Does the fastest train from ${r.from.en} to ${r.to.en} make intermediate stops?`
          : `${r.from.zh}到${r.to.zh}的直達車中途停靠哪些站？`,
        a: isEnglish
          ? `Yes. The fastest service makes ${st.stops.length} intermediate ${st.stops.length === 1 ? 'stop' : 'stops'}. Open the live timetable to see the current stopping pattern.`
          : `最快班次中途停靠 ${st.stops.join('、')}。`,
      });
    } else {
      faqs.push({
        q: isEnglish
          ? `Is there a non-stop train from ${r.from.en} to ${r.to.en}?`
          : `${r.from.zh}到${r.to.zh}有直達不停靠的班次嗎？`,
        a: isEnglish
          ? 'Yes. The fastest service is non-stop between these stations.'
          : '有。最快班次為直達車，中途不停靠其他車站。',
      });
    }
  }
  // Generic FAQs — always present so every route page ships valid FAQPage data.
  faqs.push({
    q: isEnglish
      ? `Is the ${r.from.en} to ${r.to.en} timetable free to use?`
      : `查詢 ${r.from.zh} 到 ${r.to.zh} 的${transportLabel}時刻表要付費嗎？`,
    a: isEnglish
      ? 'Yes. Search and browsing are free and require no account. The data comes from the Taiwan Ministry of Transportation TDX public API.'
      : '完全免費。資料來源為交通部 TDX 運輸資料流通服務平臺公開 API，搜尋與瀏覽都不需要註冊。',
  });
  faqs.push({
    q: isEnglish
      ? `Are delays from ${r.from.en} to ${r.to.en} updated live?`
      : `${r.from.zh}到${r.to.zh}的誤點資訊是即時的嗎？`,
    a: isEnglish
      ? `Not on this page. The timetable above is the recurring weekly pattern, as of ${dataAsOf}. Opening the live timetable retrieves delay minutes from TDX LiveBoard.`
      : `本頁的班次表不是即時的 —— 它是每週固定班表，資料截至 ${dataAsOf}。點擊「查詢即時班次」後，系統才會即時讀取 TDX LiveBoard 誤點分鐘數，並在班次卡片上以徽章標示。`,
  });
  const faqJsonLd = faqs.length ? {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  } : null;

  // --- Related routes (internal linking) ---
  // Prefer routes that share an endpoint with this one. Taking the list in array
  // order instead would point every page at the same handful of seed routes, leaving
  // the rest with no inbound internal links — the opposite of what these pages need
  // to get discovered.
  const relatedScore = (x) => {
    if (x.transport !== r.transport) return 0;
    let score = 1;
    if (x.from.id === r.to.id && x.to.id === r.from.id) score += 5; // the return trip
    if (x.from.id === r.from.id) score += 3;
    if (x.to.id === r.to.id) score += 3;
    if (x.from.id === r.to.id || x.to.id === r.from.id) score += 2;
    return score;
  };
  // Ties are broken by a hash of (this page, candidate), not alphabetically. An
  // alphabetical tie-break sent every page's spare slots to the same early slugs:
  // banqiao-* pages averaged ~12 inbound links and taipei-* ~5, and 臺北→左營 — the
  // highest-demand THSR route — was still unknown to Google. Hashing is stable
  // between builds but spreads the ties evenly across candidates.
  const related = allRoutes
    .filter((x) => !(x.from.id === r.from.id && x.to.id === r.to.id && x.transport === r.transport))
    .map((x) => ({ x, score: relatedScore(x), tie: hashString(`${slugPath}|${x.transport}/${slug(x.from.en)}-to-${slug(x.to.en)}`) }))
    .sort((a, b) => b.score - a.score || a.tie - b.tie)
    .slice(0, 6)
    .map((e) => e.x)
    .map((x) => {
      const tl = x.transport === 'hsr' ? '高鐵' : '台鐵';
      const tlEn = x.transport === 'hsr' ? 'THSR' : 'TRA';
      const routePath = `/routes/${x.transport}/${slug(x.from.en)}-to-${slug(x.to.en)}/`;
      return isEnglish
        ? `<li><a href="${SITE}/en${routePath}">${x.from.en} → ${x.to.en} ${tlEn} timetable</a></li>`
        : `<li><a href="${SITE}${routePath}">${x.from.zh} → ${x.to.zh} ${tl}時刻表</a></li>`;
    }).join('\n        ');

  // --- HTML fragments ---
  const accent = isHsr ? '#ea580c' : '#2563eb';
  const accentSoft = isHsr ? '#fff7ed' : '#eff6ff';
  const accentText = isHsr ? '#9a3412' : '#1e40af';
  const shadow = isHsr ? 'rgba(234,88,12,.5)' : 'rgba(37,99,235,.5)';

  const statsTableRows = st ? [
    `<tr><th>${isEnglish ? 'Fastest journey' : '最快車程 Fastest'}</th><td>${isEnglish ? durEn : `${dur}${st.fastestType ? `（${esc(st.fastestType)}）` : ''}`}</td></tr>`,
    `<tr><th>${isEnglish ? 'Direct trains (weekday)' : '平日直達班次 Direct trains/weekday'}</th><td>${isEnglish ? `Approx. ${st.weekdayCount}` : `約 ${st.weekdayCount} 班`}</td></tr>`,
    `<tr><th>${isEnglish ? 'Direct trains (weekend)' : '假日直達班次 Direct trains/weekend'}</th><td>${isEnglish ? `Approx. ${st.weekendCount}` : `約 ${st.weekendCount} 班`}</td></tr>`,
    `<tr><th>${isEnglish ? 'First / last departure' : '首班 / 末班 First / Last'}</th><td>${st.first} / ${st.last}</td></tr>`,
    (isHsr && st.fare && st.fare.standard)
      ? `<tr><th>${isEnglish ? 'Adult one-way fare' : '標準車廂全票 Standard fare'}</th><td>NT$${st.fare.standard}${st.fare.nonReserved ? `${isEnglish ? ' · Non-reserved ' : '　自由座 '}NT$${st.fare.nonReserved}` : ''}${st.fare.business ? `${isEnglish ? ' · Business ' : '　商務 '}NT$${st.fare.business}` : ''}</td></tr>`
      : '',
    // Only the train types that actually run this OD, so the fares match the timetable above.
    (!isHsr && st.traFares && st.traFares.length)
      ? `<tr><th>${isEnglish ? 'Adult one-way fare' : '全票單程票價 Adult fare'}</th><td>${st.traFares
          .map((f) => `${esc((isEnglish ? f.labelsEn : f.labels).join(isEnglish ? ' / ' : '／'))} NT$${f.price}`)
          .join(isEnglish ? ' · ' : '　')}</td></tr>`
      : '',
  ].filter(Boolean).join('\n          ') : '';

  const statsBlock = st ? `
      <h2>${isEnglish ? `${r.from.en} to ${r.to.en} timetable facts` : `${r.from.zh} → ${r.to.zh}・班次資訊一覽`}</h2>
      <table class="stats">
        <tbody>
          ${statsTableRows}
        </tbody>
      </table>
      <p class="src">${isEnglish
        ? `Statistics calculated from the <a href="${TDX_SOURCE}" rel="external noopener noreferrer">Taiwan MOTC TDX</a> public timetable. Data as of ${dataAsOf}. Check live results for current schedules, fares and delays.`
        : `資料統計自交通部 <a href="${TDX_SOURCE}" rel="external noopener noreferrer">TDX 運輸資料流通服務平臺</a>公開時刻表；資料截至 ${dataAsOf}。實際班次、票價與誤點請以即時查詢為準。`}</p>
      ${isEnglish
        ? `<p>${st.stops && st.stops.length ? `The fastest service makes ${st.stops.length} intermediate ${st.stops.length === 1 ? 'stop' : 'stops'}.` : 'The fastest service is non-stop.'}</p>`
        : (st.stops && st.stops.length ? `<p>最快班次中途停靠：${st.stops.map(esc).join('、')}。</p>` : '<p>最快班次為直達車，中途不停靠其他車站。</p>')}` : '';

  // Departures at or after this hour start collapsed. Cutting by time of day rather
  // than by row count keeps the visible portion meaningful across routes whose
  // frequency differs fourfold (26 to 101 services).
  const COLLAPSE_FROM_MIN = 12 * 60;

  const timetableRow = (s) => {
    const type = isEnglish
      ? s.typeNameEn ?? transportLabelEn
      : s.typeName ?? transportLabel;
    return `<tr><td>${esc(s.trainNo ?? '—')}</td><td>${esc(type)}</td><td>${s.dep}</td><td>${s.arr}</td><td>${fmtDurCell(s.durationMin, isEnglish)}</td></tr>`;
  };

  const timetableFor = (group, heading, emptyNote) => {
    const services = st ? st.services.filter((s) => s[group]) : [];
    if (!services.length) return `<h3>${heading}</h3>\n      <p>${emptyNote}</p>`;
    const early = services.filter((s) => s.depMin < COLLAPSE_FROM_MIN);
    const later = services.filter((s) => s.depMin >= COLLAPSE_FROM_MIN);
    const head = `<thead><tr>
            <th scope="col">${isEnglish ? 'Train' : '車次'}</th>
            <th scope="col">${isEnglish ? 'Type' : '車種'}</th>
            <th scope="col">${isEnglish ? 'Depart' : '出發'}</th>
            <th scope="col">${isEnglish ? 'Arrive' : '抵達'}</th>
            <th scope="col">${isEnglish ? 'Duration' : '行駛時間'}</th>
          </tr></thead>`;
    const table = (rows) => `<table class="timetable">
          ${head}
          <tbody>${rows.map(timetableRow).join('')}</tbody>
        </table>`;
    const laterLabel = isEnglish
      ? `Departures from 12:00 onwards (${later.length})`
      : `12:00 之後的班次（${later.length} 班）`;
    return [
      `<h3>${heading}</h3>`,
      early.length ? table(early) : '',
      later.length
        ? `<details class="later-departures"><summary>${laterLabel}</summary>
        ${table(later)}
        </details>`
        : '',
    ].filter(Boolean).join('\n      ');
  };

  const timetableBlock = st ? `
      <h2>${isEnglish
        ? `${r.from.en} to ${r.to.en} direct ${transportLabelEn} services`
        : `${r.from.zh} → ${r.to.zh}・直達班次時刻表`}</h2>
      <p class="src">${isEnglish
        ? `Scheduled direct services from the weekly TDX general timetable. <strong>Data as of ${dataAsOf}</strong> — this is the recurring weekly pattern, not today's running order. Extra services, retimings, delays and cancellations announced for a specific date are not shown here.`
        : `以下為 TDX 每週通用時刻表的固定直達班次，<strong>資料截至 ${dataAsOf}</strong>。這是每週的固定班表，不是今日實際運行狀況：特定日期的加班車、改點、誤點與停駛都不在此表內。`}</p>
      <p><a class="cta" href="${appDeepLink}">${isEnglish
        ? `Check today's delays for ${r.from.en} → ${r.to.en}`
        : `查詢 ${r.from.zh} → ${r.to.zh} 今日誤點`} →</a></p>
      ${timetableFor('weekday', isEnglish ? 'Weekdays (Mon–Fri)' : '平日（週一～週五）', isEnglish ? 'No direct weekday services.' : '平日無直達班次。')}
      ${timetableFor('weekend', isEnglish ? 'Weekends (Sat–Sun)' : '假日（週六、週日）', isEnglish ? 'No direct weekend services.' : '假日無直達班次。')}` : '';

  const faqBlock = faqs.length ? `
      <h2>${isEnglish ? 'Frequently asked questions' : '常見問題 FAQ'}</h2>
      <div class="faq">
        ${faqs.map((f) => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('\n        ')}
      </div>` : '';

  const ldScripts = [jsonLdWebPage, breadcrumb, faqJsonLd]
    .filter(Boolean)
    .map((j) => `<script type="application/ld+json">${JSON.stringify(j)}</script>`)
    .join('\n    ');

  const html = `<!doctype html>
<html lang="${isEnglish ? 'en' : 'zh-Hant-TW'}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="${accent}" />
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}" />
    <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1" />
    <link rel="icon" type="image/svg+xml" href="/logo.svg" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="canonical" href="${absoluteUrl}" />
    <link rel="alternate" hreflang="zh-Hant" href="${zhUrl}" />
    <link rel="alternate" hreflang="en" href="${enUrl}" />
    <link rel="alternate" hreflang="x-default" href="${zhUrl}" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="${absoluteUrl}" />
    <meta property="og:title" content="${esc(title)}" />
    <meta property="og:description" content="${esc(description)}" />
    <meta property="og:image" content="${SITE}/pwa-512x512.png" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${esc(title)}" />
    <meta name="twitter:description" content="${esc(description)}" />
    <meta name="twitter:image" content="${SITE}/pwa-512x512.png" />
    ${ldScripts}
    ${gaSnippet}
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif; margin: 0; background: linear-gradient(180deg, #fff 0%, #f1f5f9 100%); color: #0f172a; }
      main { max-width: 720px; margin: 0 auto; padding: 48px 24px 80px; }
      h1 { font-size: 32px; font-weight: 800; letter-spacing: -0.02em; margin: 0 0 12px; }
      h2 { font-size: 20px; margin: 40px 0 12px; }
      p  { line-height: 1.7; color: #475569; font-size: 15px; }
      .cta { display: inline-block; margin-top: 24px; padding: 14px 28px; background: ${accent}; color: #fff; border-radius: 999px; text-decoration: none; font-weight: 700; box-shadow: 0 12px 28px -12px ${shadow}; }
      .meta { display: inline-block; padding: 6px 14px; border-radius: 999px; background: ${accentSoft}; color: ${accentText}; font-size: 12px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; margin-bottom: 20px; }
      nav a { color: #64748b; font-size: 13px; text-decoration: none; }
      nav a:hover { color: #0f172a; }
      ul { padding-left: 20px; color: #475569; font-size: 14px; line-height: 1.9; }
      table.stats { width: 100%; border-collapse: collapse; font-size: 14px; margin: 8px 0 4px; }
      table.stats th, table.stats td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
      table.stats th { color: #334155; font-weight: 700; white-space: nowrap; width: 45%; }
      table.stats td { color: #0f172a; font-weight: 600; }
      .src { color: #94a3b8; font-size: 12px; }
      .timetable { width: 100%; border-collapse: collapse; font-size: 14px; margin: 6px 0 12px; }
      .timetable th, .timetable td { text-align: left; padding: 7px 10px; border-bottom: 1px solid #e2e8f0; }
      .timetable thead th { color: #64748b; font-size: 12px; font-weight: 700; white-space: nowrap; }
      .timetable td { color: #0f172a; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .timetable td:nth-child(2) { font-weight: 500; color: #475569; }
      details.later-departures { margin: 0 0 16px; }
      details.later-departures > summary { cursor: pointer; color: ${accentText}; font-weight: 700; font-size: 14px; padding: 8px 0; }
      .faq details { border-bottom: 1px solid #e2e8f0; padding: 10px 0; }
      .faq summary { cursor: pointer; font-weight: 700; color: #0f172a; font-size: 15px; }
      .faq p { margin: 8px 0 0; }
      .related a { color: ${accentText}; text-decoration: none; font-weight: 600; }
      .related a:hover { text-decoration: underline; }
    </style>
  </head>
  <body>
    <main>
      <nav><a href="${SITE}${isEnglish ? '/en/' : '/'}">← ${isEnglish ? 'Back to home' : '回首頁 Home'}</a></nav>
      <div class="meta">${transportLabel} · ${transportLabelEn}</div>
      <h1>${isEnglish ? `${titleNameEn(r.from)} to ${titleNameEn(r.to)} ${transportLabelEn} timetable` : `${titleNameZh(r.from)} 到 ${titleNameZh(r.to)}・${transportLabel}時刻表`}</h1>
      <p>${esc(intro)}</p>
      <a class="cta" href="${appDeepLink}">${isEnglish ? `Check live ${r.from.en} → ${r.to.en} trains` : `查詢 ${r.from.zh} → ${r.to.zh} 即時班次`} →</a>
${statsBlock}
${timetableBlock}
      <h2>${isEnglish ? 'Route overview' : '關於這段路線'}</h2>
      <p>${isEnglish
        ? `This page summarizes ${transportLabelEn} services from ${r.from.en} to ${r.to.en}. Open the live search to view trains for today and the next 13 days, including fares, stopping patterns and delays.`
        : `本頁提供 ${r.from.zh}（${r.from.en}）出發前往 ${r.to.zh}（${r.to.en}）的 ${transportLabel} 班次資訊入口。點擊上方按鈕即會開啟鐵道查詢 App 並自動填入起訖站，顯示今日起兩週內所有班次、票價、停靠站以及即時誤點狀態。`}</p>

      <h2>${isEnglish ? 'What you can check' : '你可以做什麼'}</h2>
      <ul>
        ${isEnglish
          ? `<li>Full-day ${r.from.en} ↔ ${r.to.en} schedules and fares</li>
        <li>Intermediate stops and arrival/departure times</li>
        <li>Live delay minutes</li>
        <li>Metro, airport MRT, light rail and BRT transfer hints</li>
        <li>Favourite trains and departure reminders</li>`
          : `<li>即時查詢 ${r.from.zh} ↔ ${r.to.zh} 全日班次與票價</li>
        <li>檢視列車停靠站與各站到離時間</li>
        <li>查看當日誤點分鐘數（綠色準點 / 紅色誤點）</li>
        <li>展開停靠站查看 捷運 / 機捷 / 高捷 / 輕軌 / BRT 轉乘提示</li>
        <li>將常用班次加入最愛、開啟提醒</li>`}
      </ul>
${faqBlock}${isEnglish ? '' : `
      <p>排連假出遊？${ROAMJELLY_HOLIDAYS.year} 年的連假日期與請假攻略整理在<a href="${ROAMJELLY_HOLIDAYS.url}">果凍漫遊 ${ROAMJELLY_HOLIDAYS.year} 連假一覽</a>，可以先看哪幾天好訂票。</p>`}
      <h2>${isEnglish ? 'Other popular routes' : '其他熱門路線 Other routes'}</h2>
      <ul class="related">
        ${related}
      </ul>

      ${siteFooter(isEnglish)}
    </main>
  </body>
</html>
`;
  return { pathname, html, url: absoluteUrl };
}

function hubPageFor(hub, locale = 'zh') {
  const isEnglish = locale === 'en';
  const t = isEnglish ? hub.en : hub.zh;
  const basePathname = `/${hub.slug}/`;
  const pathname = `${isEnglish ? '/en' : ''}${basePathname}`;
  const absoluteUrl = SITE + pathname;
  const zhUrl = SITE + basePathname;
  const enUrl = `${SITE}/en${basePathname}`;
  const homeUrl = `${SITE}${isEnglish ? '/en/' : '/'}`;
  const appDeepLink = `${homeUrl}?transport=${hub.appQuery}`;

  // `lead` is the visible intro paragraph and has no length budget; `desc` is the
  // SERP snippet and does. They are separate fields precisely so the on-page copy
  // does not have to be shortened to fit a snippet — see MAX_DESCRIPTION.
  const metaDescription = t.desc ?? t.lead;
  recordMetaBudget(pathname, t.title, metaDescription, isEnglish);

  // Every route page for the two rail hubs, grouped by origin station. This used to
  // be the first 8 routes only, so each hub was one hop from 8 of its 55 / 155 pages
  // and the rest depended on the sitemap alone — Search Console showed most of them
  // as "Discovered – currently not indexed". Groups follow ROUTES order (seeds first).
  const hubRoutes = (hub.role === 'train' || hub.role === 'hsr')
    ? ROUTES.filter((x) => x.transport === (hub.role === 'hsr' ? 'hsr' : 'train'))
    : [];
  const byOrigin = new Map();
  for (const x of hubRoutes) {
    if (!byOrigin.has(x.from.id)) byOrigin.set(x.from.id, { from: x.from, routes: [] });
    byOrigin.get(x.from.id).routes.push(x);
  }
  const relatedRoutes = [...byOrigin.values()].map(({ from, routes }) => {
    const items = routes.map((x) => {
      const routePath = `/routes/${x.transport}/${slug(x.from.en)}-to-${slug(x.to.en)}/`;
      return isEnglish
        ? `<li><a href="${SITE}/en${routePath}">${x.from.en} → ${titleNameEn(x.to)}</a></li>`
        : `<li><a href="${SITE}${routePath}">${x.from.zh} → ${titleNameZh(x.to)}</a></li>`;
    }).join('\n          ');
    return `<h3>${isEnglish ? `From ${titleNameEn(from)}` : `${titleNameZh(from)}出發`}</h3>
        <ul class="related">
          ${items}
        </ul>`;
  }).join('\n        ');

  // Cross-links to the other hubs — this is the navigational cluster that makes the
  // six functions read as a coherent set of sitelink candidates.
  const otherHubs = HUBS.filter((h) => h.slug !== hub.slug).map((h) => {
    const ht = isEnglish ? h.en : h.zh;
    return `<li><a href="${SITE}${isEnglish ? '/en' : ''}/${h.slug}/">${esc(ht.nav)}</a></li>`;
  }).join('\n        ');

  const jsonLdWebPage = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    '@id': `${absoluteUrl}#webpage`,
    url: absoluteUrl,
    name: t.title,
    description: metaDescription,
    inLanguage: isEnglish ? 'en' : 'zh-Hant-TW',
    dateModified: SITEMAP_LASTMOD,
    isPartOf: { '@type': 'WebSite', '@id': `${SITE}/#website`, url: `${SITE}/` },
    publisher: publisherNode,
    citation: hub.citation ?? TDX_SOURCE,
  };
  const breadcrumb = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: isEnglish ? 'Home' : '首頁', item: homeUrl },
      { '@type': 'ListItem', position: 2, name: t.nav, item: absoluteUrl },
    ],
  };
  // Question-and-answer pairs, printed on the page and mirrored as FAQPage JSON-LD.
  // Each answer opens with the answer itself, which is the form answer engines quote.
  const faq = t.faq ?? [];
  const faqLd = faq.length ? {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': `${absoluteUrl}#faq`,
    mainEntity: faq.map(([q, a]) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  } : null;
  const faqBlock = faq.length ? `
      <h2>${isEnglish ? 'Frequently asked questions' : '常見問題'}</h2>
${faq.map(([q, a]) => `      <h3>${esc(q)}</h3>
      <p>${esc(a)}</p>`).join('\n')}
` : '';

  const statsBlock = (hub.role === 'bus' && busCityStats.length) ? `
      <h2>${isEnglish ? 'Coverage by city' : '各城市收錄的路線與站位'}</h2>
      <p>${isEnglish
        ? 'Counted from the TDX bus data this site carries. A stop location is one TDX station: the poles at one spot count once.'
        : '以下數字由本站收錄的 TDX 公車資料直接計算。站位是 TDX 的 Station：同一地點的站牌算一個。'}</p>
      <table class="stats">
        <thead><tr><th>${isEnglish ? 'City' : '城市'}</th><th>${isEnglish ? 'Routes' : '路線數'}</th><th>${isEnglish ? 'Stop locations' : '站位數'}</th><th>${isEnglish ? 'Data as of' : '資料截至'}</th></tr></thead>
        <tbody>
${busCityStats.map((c) => `          <tr><td>${isEnglish ? c.en : c.zh}</td><td>${c.routes.toLocaleString('en-US')}</td><td>${c.stations.toLocaleString('en-US')}</td><td>${c.asOf}</td></tr>`).join('\n')}
        </tbody>
      </table>
` : '';

  const ldScripts = [jsonLdWebPage, breadcrumb, faqLd].filter(Boolean)
    .map((j) => `<script type="application/ld+json">${JSON.stringify(j)}</script>`)
    .join('\n    ');

  const bullets = t.bullets.map((b) => `<li>${esc(b)}</li>`).join('\n        ');
  const hubTransportLabel = hub.role === 'hsr' ? (isEnglish ? 'THSR' : '高鐵') : (isEnglish ? 'TRA' : '台鐵');
  const relatedBlock = relatedRoutes ? `
      <h2>${isEnglish ? `All ${hubTransportLabel} route timetables (${hubRoutes.length})` : `全部${hubTransportLabel}路線時刻表（${hubRoutes.length} 條）`}</h2>
      <div class="routes">
        ${relatedRoutes}
      </div>` : '';

  const html = `<!doctype html>
<html lang="${isEnglish ? 'en' : 'zh-Hant-TW'}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="${hub.accent}" />
    <title>${esc(t.title)}</title>
    <meta name="description" content="${esc(metaDescription)}" />
    <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1" />
    <link rel="icon" type="image/svg+xml" href="/logo.svg" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="canonical" href="${absoluteUrl}" />
    <link rel="alternate" hreflang="zh-Hant" href="${zhUrl}" />
    <link rel="alternate" hreflang="en" href="${enUrl}" />
    <link rel="alternate" hreflang="x-default" href="${zhUrl}" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="${absoluteUrl}" />
    <meta property="og:title" content="${esc(t.title)}" />
    <meta property="og:description" content="${esc(metaDescription)}" />
    <meta property="og:image" content="${SITE}/pwa-512x512.png" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${esc(t.title)}" />
    <meta name="twitter:description" content="${esc(metaDescription)}" />
    <meta name="twitter:image" content="${SITE}/pwa-512x512.png" />
    ${ldScripts}
    ${gaSnippet}
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif; margin: 0; background: linear-gradient(180deg, #fff 0%, #f1f5f9 100%); color: #0f172a; }
      main { max-width: 720px; margin: 0 auto; padding: 48px 24px 80px; }
      h1 { font-size: 32px; font-weight: 800; letter-spacing: -0.02em; margin: 0 0 12px; }
      h2 { font-size: 20px; margin: 40px 0 12px; }
      p  { line-height: 1.7; color: #475569; font-size: 15px; }
      .cta { display: inline-block; margin-top: 24px; padding: 14px 28px; background: ${hub.accent}; color: #fff; border-radius: 999px; text-decoration: none; font-weight: 700; box-shadow: 0 12px 28px -12px ${hub.shadow}; }
      .meta { display: inline-block; padding: 6px 14px; border-radius: 999px; background: ${hub.accentSoft}; color: ${hub.accentText}; font-size: 12px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; margin-bottom: 20px; }
      nav a { color: #64748b; font-size: 13px; text-decoration: none; }
      nav a:hover { color: #0f172a; }
      ul { padding-left: 20px; color: #475569; font-size: 14px; line-height: 1.9; }
      .related a, .hubs a { color: ${hub.accentText}; text-decoration: none; font-weight: 600; }
      .related a:hover, .hubs a:hover { text-decoration: underline; }
      h3 { font-size: 16px; margin: 24px 0 4px; color: #0f172a; }
      .routes h3 { font-size: 15px; margin: 20px 0 4px; color: #0f172a; }
      .routes .related { display: flex; flex-wrap: wrap; gap: 2px 18px; list-style: none; padding: 0; margin: 0; }
      .stats { border-collapse: collapse; width: 100%; font-size: 14px; color: #334155; }
      .stats th, .stats td { padding: 8px 10px; border-bottom: 1px solid #e2e8f0; text-align: right; font-variant-numeric: tabular-nums; }
      .stats th:first-child, .stats td:first-child { text-align: left; }
      .stats th { color: #64748b; font-weight: 600; }
    </style>
  </head>
  <body>
    <main>
      <nav><a href="${homeUrl}">← ${isEnglish ? 'Back to home' : '回首頁 Home'}</a></nav>
      <div class="meta">${esc(t.nav)}</div>
      <h1>${esc(t.nav)}</h1>
      <p>${esc(t.lead)}</p>
      <a class="cta" href="${appDeepLink}">${isEnglish ? 'Open the live search' : '開始即時查詢'} →</a>

      <h2>${isEnglish ? 'What you can do' : '你可以做什麼'}</h2>
      <ul>
        ${bullets}
      </ul>
${relatedBlock}${statsBlock}${faqBlock}
      <h2>${isEnglish ? 'More features' : '其他功能'}</h2>
      <ul class="hubs">
        ${otherHubs}
      </ul>

      ${siteFooter(isEnglish, hub.footerSource)}
    </main>
  </body>
</html>
`;
  return { pathname, html, url: absoluteUrl, basePathname };
}

// About / data / privacy page. Every statement here has to stay true of the code:
// the refresh cadence is .github/workflows/fetch-tdx-data.yml (daily timetables every day,
// rail stations/weekly timetables every four days, rail fares monthly) and fetch-tdx-metro.yml
// (metro stations/timetables weekly, metro fares monthly), the
// daily-timetable window is DAILY_WINDOW_DAYS, THSR having no delay data is getTHSRLiveBoard, the logged
// fields are the INSERT in api/log.ts, the bus snapshot is weekly (fetch-tdx-bus.yml), and YouBike data is
// the operator's nationwide feed with data.taipei as the Taipei-only backup (src/lib/youbikeFeed.ts).
// Change one of those and this copy with it.
function aboutPageFor(locale = 'zh') {
  const isEnglish = locale === 'en';
  const pathname = `${isEnglish ? '/en' : ''}${ABOUT_PATH}`;
  const absoluteUrl = SITE + pathname;
  const zhUrl = SITE + ABOUT_PATH;
  const enUrl = `${SITE}/en${ABOUT_PATH}`;
  const homeUrl = `${SITE}${isEnglish ? '/en/' : '/'}`;
  const dataAsOf = TRA_DATA_AS_OF > THSR_DATA_AS_OF ? TRA_DATA_AS_OF : THSR_DATA_AS_OF;

  const title = isEnglish
    ? 'About Taiwanrail | Data Sources, Updates & Privacy'
    : '關於鐵道查詢 Taiwanrail｜資料來源與隱私聲明';
  const description = isEnglish
    ? 'Who runs Taiwanrail, where its timetable and fare data comes from, how often it refreshes, what it logs, and how sponsored links are labelled.'
    : '鐵道查詢 Taiwanrail 由誰維護、時刻表與票價資料從哪裡來、多久更新、記錄哪些資料，以及贊助連結如何標示。';
  recordMetaBudget(pathname, title, description, isEnglish);

  const sections = isEnglish ? [
    ['What this is', [
      'Taiwanrail is a free timetable and fare search for Taiwan public transport: Taiwan Railway (TRA), Taiwan High Speed Rail (THSR), seven metro and light-rail systems (Taipei, New Taipei, Taoyuan, Taichung and Kaohsiung MRT, Kaohsiung and Danhai LRT), live city-bus arrival times in Taipei, New Taipei, Taoyuan, Taichung and Kaohsiung, live YouBike station availability across Taiwan, and door-to-door journey planning. No account is needed.',
      'It is an independent, unofficial site. It is not affiliated with Taiwan Railway Corporation, Taiwan High Speed Rail Corporation, any metro or bus operator, or YouBike. Buy tickets through the official channels.',
    ]],
    ['Where the data comes from', [
      `Timetables, fares and station lists come from the Ministry of Transportation and Communications <a href="${TDX_SOURCE}" rel="external noopener noreferrer">TDX open data platform</a> and are published with the site: rail station lists and weekly timetables refresh automatically every four days, daily timetables update every day (covering roughly the next two weeks, so extra trains and cancellations already announced by the operator are included; dates beyond that use the regular weekly timetable), metro station lists and timetables refresh weekly, and fares refresh monthly. The current timetable data is as of ${dataAsOf}.`,
      'TRA delays and metro arrival boards are fetched live when you search. THSR publishes no live delay feed, so THSR trains never show a delay figure. Place-name search uses OpenStreetMap Nominatim.',
      'Bus stops and routes also come from TDX and are refreshed weekly; estimated bus arrival times are fetched live from TDX while a stop or route page is open, every 60 seconds.',
      `YouBike station and bike counts come from <a href="https://www.youbike.com.tw/" rel="external noopener noreferrer">YouBike</a>’s own nationwide station feed, re-read every 60 seconds. When that feed cannot be reached, the Taipei City open-data feed is used instead; it covers Taipei City only and the page says so.`,
    ]],
    ['Accuracy', [
      'Data is shown as published by TDX and can lag behind changes made at short notice. Before travelling, check station announcements or the operator’s own app, especially during typhoons, maintenance and holidays.',
    ]],
    ['Sponsored links', [
      'Some pages show travel offers labelled “贊助／合作推薦” (sponsored / partner). The site may earn a commission when you use one. Sponsored offers never change train, fare or route results.',
    ]],
    ['Privacy', [
      'When you search, the site records the stations (for buses the stop or route, for YouBike the station, and the text typed into the bus or YouBike search box), travel date, result count, language, device type, browser and the approximate region derived from your IP address (country and city), to see which routes people use. Your precise location is recorded only if you allow the browser to share it. Feedback you send through the in-app form is stored together with the same device, browser and approximate-region details.',
      'Favourite trains, bus stops and YouBike stations, recent searches and the offline snapshot stay in your browser’s local storage and are not uploaded. Google Analytics measures page views.',
    ]],
    ['Contact', [
      `Use the Feedback button in the <a href="${homeUrl}">app</a> to report wrong data or request a feature.`,
    ]],
  ] : [
    ['這是什麼', [
      '鐵道查詢 Taiwanrail 是免費、免註冊的台灣大眾運輸查詢工具：台鐵、高鐵、7 個捷運與輕軌系統（台北、新北、桃園、台中、高雄捷運，高雄與淡海輕軌）、臺北、新北、桃園、臺中、高雄的市區公車到站時間、全台 YouBike 站點即時車位，以及門到門行程規劃。',
      '本站為獨立開發的非官方網站，與國營臺灣鐵路股份有限公司、台灣高速鐵路股份有限公司、各捷運與公車營運機構及 YouBike 微笑單車均無隸屬或合作關係。購票請使用官方管道。',
    ]],
    ['資料來源與更新頻率', [
      `時刻表、票價與車站資料來自交通部 <a href="${TDX_SOURCE}" rel="external noopener noreferrer">TDX 運輸資料流通服務平臺</a>，並隨網站重新發布：台鐵與高鐵的車站與每週固定時刻表每四天自動更新，每日時刻表每天更新（約涵蓋未來兩週，營運單位已公告的加班車與停駛都會反映，更後面的日期改用每週固定時刻表）；捷運車站與時刻表每週更新；票價每月自動更新一次。目前時刻表資料截至 ${dataAsOf}。`,
      '台鐵誤點與捷運到站看板在查詢時即時取得。高鐵沒有公開的即時誤點資料，因此高鐵班次不顯示誤點分鐘數。地名搜尋使用 OpenStreetMap Nominatim。',
      '公車站牌與路線同樣來自 TDX，每週更新一次；公車預估到站時間在開著站牌頁或路線頁時向 TDX 即時取得，每 60 秒更新。',
      `YouBike 站點與車位數來自 <a href="https://www.youbike.com.tw/" rel="external noopener noreferrer">YouBike 微笑單車</a>官方的全國站點資料，每 60 秒重新取得。官方資料無法取得時改用臺北市資料大平臺，此時只有臺北市的站點，頁面會註明。`,
    ]],
    ['準確性', [
      '資料依 TDX 公布內容呈現，臨時異動可能尚未更新。出發前請以車站公告或營運單位官方 App 為準，颱風、施工與連假期間尤其如此。',
    ]],
    ['贊助連結', [
      '部分頁面會顯示標有「贊助／合作推薦」的旅遊連結，透過連結消費時本站可能獲得佣金。贊助內容不會影響班次、票價或路線查詢結果。',
    ]],
    ['隱私', [
      '查詢時，本站會記錄起訖站（公車為站牌或路線，YouBike 為站點，以及在公車、YouBike 搜尋框輸入的文字）、乘車日期、結果筆數、語言、裝置類型、瀏覽器，以及由 IP 推估的大致地區（國家與城市），用來了解大家常查哪些路線。只有在你允許瀏覽器定位時，才會一併記錄定位座標。透過 App 內「意見回饋」送出的留言，會連同裝置、瀏覽器與大致地區一起保存。',
      '最愛班次、常用公車站牌與 YouBike 站點、最近搜尋與離線快照只存在你瀏覽器的本機儲存空間，不會上傳。本站使用 Google Analytics 統計瀏覽量。',
    ]],
    ['聯絡我們', [
      `發現資料錯誤或想要新功能，請使用 <a href="${homeUrl}">App</a> 內的「意見回饋」按鈕。`,
    ]],
  ];
  const body = sections.map(([h, paras]) => `      <h2>${esc(h)}</h2>
${paras.map((p) => `      <p>${p}</p>`).join('\n')}`).join('\n');

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'AboutPage',
        '@id': `${absoluteUrl}#webpage`,
        url: absoluteUrl,
        name: title,
        description,
        inLanguage: isEnglish ? 'en' : 'zh-Hant-TW',
        dateModified: SITEMAP_LASTMOD,
        isPartOf: { '@type': 'WebSite', '@id': `${SITE}/#website`, url: `${SITE}/` },
        about: { '@id': ORGANIZATION_ID },
        mainEntity: { '@id': ORGANIZATION_ID },
      },
      {
        ...publisherNode,
        description: isEnglish
          ? 'Independent, unofficial search for Taiwan rail and metro timetables and fares, city-bus arrival times, YouBike station availability and door-to-door journeys. Transit data comes from the MOTC TDX open data platform; YouBike data from YouBike’s own station feed.'
          : '獨立開發的非官方台灣大眾運輸查詢工具：台鐵、高鐵與捷運時刻票價、市區公車到站時間、YouBike 站點車位與行程規劃。運輸資料來自交通部 TDX 運輸資料流通服務平臺，YouBike 資料來自 YouBike 官方站點資料。',
        areaServed: { '@type': 'Country', name: 'Taiwan' },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: isEnglish ? 'Home' : '首頁', item: homeUrl },
          { '@type': 'ListItem', position: 2, name: isEnglish ? 'About' : '關於本站', item: absoluteUrl },
        ],
      },
    ],
  };

  const html = `<!doctype html>
<html lang="${isEnglish ? 'en' : 'zh-Hant-TW'}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#0b1220" />
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}" />
    <meta name="robots" content="index, follow" />
    <link rel="icon" type="image/svg+xml" href="/logo.svg" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="canonical" href="${absoluteUrl}" />
    <link rel="alternate" hreflang="zh-Hant" href="${zhUrl}" />
    <link rel="alternate" hreflang="en" href="${enUrl}" />
    <link rel="alternate" hreflang="x-default" href="${zhUrl}" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="${absoluteUrl}" />
    <meta property="og:title" content="${esc(title)}" />
    <meta property="og:description" content="${esc(description)}" />
    <meta property="og:image" content="${SITE}/pwa-512x512.png" />
    <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
    ${gaSnippet}
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif; margin: 0; background: #f8fafc; color: #0f172a; }
      main { max-width: 680px; margin: 0 auto; padding: 48px 16px 80px; }
      h1 { font-size: 30px; font-weight: 800; letter-spacing: -0.02em; margin: 0 0 12px; }
      h2 { font-size: 19px; margin: 36px 0 10px; }
      p  { line-height: 1.75; color: #334155; font-size: 15px; }
      a  { color: #1d4ed8; }
      nav a { color: #64748b; font-size: 13px; text-decoration: none; }
    </style>
  </head>
  <body>
    <main>
      <nav><a href="${homeUrl}">← ${isEnglish ? 'Back to home' : '回首頁 Home'}</a></nav>
      <h1>${isEnglish ? 'About Taiwanrail' : '關於鐵道查詢 Taiwanrail'}</h1>
${body}
      ${siteFooter(isEnglish)}
    </main>
  </body>
</html>
`;
  return { pathname, html, url: absoluteUrl, basePathname: ABOUT_PATH };
}

async function main() {
  // Route pages promise real timetable-derived facts. If a required committed
  // dataset is truncated or unreadable, fail before touching existing pages or
  // the sitemap instead of silently replacing useful content with thin output.
  if (!traTimetableRaw || !thsrTimetable.length) {
    throw new Error('Required timetable data is missing or invalid; generation aborted before writing output.');
  }

  // Render everything first, then write. A title or description that overflows its
  // SERP budget is a content defect, and shipping half a run of them is worse than
  // shipping none — so the whole build fails before any existing page is replaced.
  const routePages = ROUTES.flatMap((r) => [pageFor(r, ROUTES, 'zh'), pageFor(r, ROUTES, 'en')])
    .map((page) => ({ ...page, basePathname: page.pathname.replace(/^\/en/, '') }));
  // Section hub landing pages (台鐵 / 高鐵 / 捷運 / 公車 / 單車 / 行程) — sitelink candidates.
  const hubPages = HUBS.flatMap((hub) => [hubPageFor(hub, 'zh'), hubPageFor(hub, 'en')]);
  const aboutPages = [aboutPageFor('zh'), aboutPageFor('en')];

  if (metaBudgetViolations.length) {
    throw new Error(
      `${metaBudgetViolations.length} page(s) exceed the SERP metadata budget; nothing was written:\n- ` +
      metaBudgetViolations.join('\n- '),
    );
  }

  const generated = [];
  for (const { pathname, html, url, basePathname } of [...routePages, ...hubPages, ...aboutPages]) {
    const filePath = join(OUT_ROOT, pathname.replace(/^\//, ''), 'index.html');
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, html, 'utf8');
    console.log(`  ✓ ${pathname}`);
    generated.push({ url, basePathname });
  }
  const hubCount = hubPages.length;
  const aboutCount = aboutPages.length;

  // Sitemap: ONLY canonical, indexable URLs. The homepage tab-switch variants
  // (?transport=hsr / ?transport=train) are intentionally excluded — they are
  // client-side duplicates of "/" (canonical -> "/") and only generated GSC
  // "Discovered – currently not indexed" noise when listed here.
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
  <url>
    <loc>${SITE}/</loc>
    <xhtml:link rel="alternate" hreflang="zh-Hant" href="${SITE}/" />
    <xhtml:link rel="alternate" hreflang="en" href="${SITE}/en/" />
    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE}/" />
    <lastmod>${SITEMAP_LASTMOD}</lastmod>
  </url>
  <url>
    <loc>${SITE}/en/</loc>
    <xhtml:link rel="alternate" hreflang="zh-Hant" href="${SITE}/" />
    <xhtml:link rel="alternate" hreflang="en" href="${SITE}/en/" />
    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE}/" />
    <lastmod>${SITEMAP_LASTMOD}</lastmod>
  </url>
${generated.map((g) => {
    const zhUrl = `${SITE}${g.basePathname}`;
    const enUrl = `${SITE}/en${g.basePathname}`;
    return `  <url>
    <loc>${g.url}</loc>
    <xhtml:link rel="alternate" hreflang="zh-Hant" href="${zhUrl}" />
    <xhtml:link rel="alternate" hreflang="en" href="${enUrl}" />
    <xhtml:link rel="alternate" hreflang="x-default" href="${zhUrl}" />
    <lastmod>${SITEMAP_LASTMOD}</lastmod>
  </url>`;
  }).join('\n')}
</urlset>
`;
  await writeFile(join(OUT_ROOT, 'sitemap.xml'), sitemap, 'utf8');
  console.log(`  ✓ sitemap.xml (${generated.length - hubCount - aboutCount} route pages + ${hubCount} hub pages + ${aboutCount} about pages + 2 base URLs)`);

  // The SPA maps a deep-linked search back to its indexable static page. That map
  // used to be hand-kept in App.tsx, which silently went stale the moment the route
  // list stopped being hand-written. Emitting it from the same ROUTES the pages are
  // built from makes drift impossible.
  const entries = ROUTES
    .map((r) => `  '${r.transport}:${r.from.id}:${r.to.id}': '/routes/${r.transport}/${slug(r.from.en)}-to-${slug(r.to.en)}/',`)
    .join('\n');
  const featured = FEATURED_ROUTES.map((f) => {
    const r = ROUTES.find((x) => x.transport === f.transport && x.from.id === f.from.id && x.to.id === f.to.id);
    if (!r) throw new Error(`FEATURED_ROUTES entry has no route page: ${f.transport} ${f.from.zh}→${f.to.zh}`);
    const tl = r.transport === 'hsr' ? '高鐵' : '台鐵';
    const tlEn = r.transport === 'hsr' ? 'THSR' : 'TRA';
    return {
      path: `/routes/${r.transport}/${slug(r.from.en)}-to-${slug(r.to.en)}/`,
      zh: `${titleNameZh(r.from)}→${titleNameZh(r.to)} ${tl}`,
      en: `${titleNameEn(r.from)} → ${titleNameEn(r.to)} ${tlEn}`,
    };
  });
  const module = `/**
 * GENERATED by scripts/generate-route-pages.mjs — do not edit by hand.
 *
 * Maps a \`transport:fromId:toId\` search to the canonical static route page, so a
 * deep-linked search can point its canonical tag at something indexable.
 */
export const INDEXABLE_ROUTE_PATHS: Record<string, string> = {
${entries}
};

/** Route pages linked from the homepage footer — see FEATURED_ROUTES in the generator. */
export const FEATURED_ROUTE_LINKS: ReadonlyArray<{ path: string; zh: string; en: string }> = [
${featured.map((f) => `  { path: '${f.path}', zh: '${f.zh}', en: '${f.en}' },`).join('\n')}
];
`;
  await writeFile(resolve(process.cwd(), 'src', 'lib', 'indexableRoutes.ts'), module, 'utf8');
  console.log(`  ✓ src/lib/indexableRoutes.ts (${ROUTES.length} routes, ${featured.length} featured)`);

  // The same featured links go into index.html's <noscript> block, so they are in the
  // raw HTML of "/" and "/en/" — discoverable without waiting for Google's render queue.
  const indexPath = resolve(process.cwd(), 'index.html');
  const indexHtml = readFileSync(indexPath, 'utf8');
  const START = '<!-- featured-routes:start -->';
  const END = '<!-- featured-routes:end -->';
  const a = indexHtml.indexOf(START);
  const b = indexHtml.indexOf(END);
  if (a < 0 || b < a) throw new Error(`index.html is missing the ${START} … ${END} markers`);
  const links = featured.map((f) => `          <li><a href="${f.path}">${esc(f.zh)}時刻表</a></li>`).join('\n');
  const nextIndex = `${indexHtml.slice(0, a + START.length)}\n${links}\n          ${indexHtml.slice(b)}`;
  if (nextIndex !== indexHtml) {
    await writeFile(indexPath, nextIndex, 'utf8');
    console.log(`  ✓ index.html (${featured.length} featured route links)`);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
