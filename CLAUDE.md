# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Brand refresh proposal and implementation checklist: [docs/brand-refresh-plan.md](docs/brand-refresh-plan.md).
This is a pending visual proposal; `DESIGN.md` remains the active product design contract.

A bilingual (Traditional Chinese / English) single-page web app for searching Taiwan public
transit — timetables, fares, stops, live delays and door-to-door journey planning — covering
**TRA (台鐵, Taiwan Railways)**, **THSR (高鐵, High Speed Rail)**, **7 metro/light-rail
systems** (Taipei, New Taipei, Taoyuan, Taichung, Kaohsiung MRT + Kaohsiung/Danhai LRT), and city buses
in five cities (see 公車). React 19 +
Vite 6 + Tailwind 4, deployed on Vercel at `taiwanrail.vercel.app`. All transit data originates
from the government **TDX** open API (`tdx.transportdata.tw`); geocoding uses OSM Nominatim and
bike-share uses YouBike's own nationwide station feed, with data.taipei's Taipei feed as a backup (see 單車).

The UI is essentially one monolithic component: `src/App.tsx` (~275KB), which lazy-loads
`JourneyPlanner.tsx` and `MetroSearch.tsx`. Files under `src/components/` and `src/lib/` are
supporting pieces it imports.

The chrome is a 40 px header (hamburger left; 提醒清單 bell and 只看收藏 heart right), a side menu
(`src/components/AppDrawer.tsx`: brand, settings, language, feedback, 「更多工具服務」 from
`src/lib/featuredTools.ts`, and last 「功能更新記錄」, which closes the menu and opens the lazy
`ChangelogModal.tsx`) and the six main tabs as a floating glass bar at the bottom
(`src/components/BottomTabBar.tsx`, `switchMainTab` in App). The brand `<h1>` stays in the header as
`sr-only`: the prerender waits for an `h1`, and the drawer is only rendered while open. The bar's height
is the CSS variable `--tabbar-space` (index.css); the page pads its bottom by it and every bottom-fixed
toast sits above it, while sheets, modals and the bus keypad use higher z-indexes and cover it.

The TRA/THSR result list renders one `src/components/TrainTicket.tsx` per train (a ticket-style
card: colour rail + main body + dashed "stub" holding favourite/calendar/share and the booking
button). It is presentational only; `App.tsx` computes status/urgency and owns every handler, the
"現在" divider, hour anchors, the departed-trains collapse and the one-time tap hint
(`tw-ticket-hint-seen` in localStorage). The detail panel (bottom sheet on mobile, inline on
desktop) still lives in `App.tsx`: `detailHeader` (pinned summary + fare/live pills),
`trainStopsContent` (stops timeline with a fixed left time column) and `detailActions` (footer bar).
Today's TRA delays come from two live sources merged by `mergeRailLiveDelays` (`src/lib/railLiveDelays.ts`,
`npm run test:live-delay`): the origin station's `LiveBoard` (wins where present) and
the network-wide `v2/Rail/TRA/LiveTrainDelay` (every running train, so trains already past the origin or
still far up the line also get a delay). Both are fetched at search time and refreshed every 2 minutes while
today's results are shown. They never block the timetable: `fetchTimetable` paints the trains first and lays
the delays over them when they arrive, dropping a reply if a newer search has started. A delayed train's departure, arrival and not-yet-passed stop times are shown
shifted by the delay in red (scheduled departure struck through). Only result-list trains are fed to
`recordDelayBatch` — the whole-network feed would evict its 200-train history.
THSR reserved-seat availability (`getTHSRSeatStatus`, parsing in `src/lib/thsrSeats.ts`,
`npm run test:thsr-seats`) is fetched once per search, never polled, and never blocks the timetable. Today
uses the whole-network station board `v2/Rail/THSR/AvailableSeatStatusList` (one shared URL, gateway TTL
10 min). The board only lists trains departing soon, so when a not-yet-departed result train is missing from
it, today's `v2/Rail/THSR/AvailableSeatStatus/Train/OD/{o}/to/{d}/TrainDate/{date}` fills the gaps
(`mergeSeatResults`: the board wins on overlap; each entry keeps its own `asOf`). Other dates use that OD
endpoint alone. OD TTL is 10 min when `TrainDate` is today (Taipei), 1 h otherwise. Both quota choices are
deliberate: TDX's free tier is ~3 points/month. Statuses are three levels only (O/L/X on the board,
Available/Limited/Full on OD; the array was renamed `Items` → `AvailableSeats` in 2026-07 — both are read),
shown as a 「對號座 標準 ●有位 商務 ●售完」 row on the HSR ticket and beside the 標準／商務 fares in the
detail header. An unreadable status shows nothing — never guess 「有位」.
`DailyTimetableOD.StopCount` is only set by the static timetable path, so the "經停 N 站" pill
degrades to "停靠站" when a result came from the live proxy.
**Where the train is now** (today only) is estimated, never GPS: `src/lib/trainPosition.ts` (pure,
`npm run test:train-position`) turns a train's stop times + delay + Taipei now into a state
(待發 / 進站中 / 停靠中 / 行駛中 / 已抵達), the segment and a 0–1 progress on a scheduled-time scale, and
the caption. The list ticket turns its duration hairline into a track with a moving train head only
while the train is actually on the line (running or dwelling); full stop lists come from
`getTrainStopsIndex` (the static daily/weekly timetable the OD search just loaded — no extra request,
empty after a live-proxy result, so the ticket keeps the hairline). The detail header carries
`TrainPositionStrip` (origin→destination ticks spaced by travel time), and on mobile the stop list is a
`TrainFollowScroller` that keeps the train's row in view until the rider scrolls, then offers
「回到列車位置」 (rows carry `data-stop-id`). Captions say 「約」 and fall back to 「表定」/「依時刻表推算」
without a live delay reading (always for THSR). Movement comes from one shared 15 s clock
(`useTaipeiClock`) with a 1 s ease (none under reduced motion), so App itself does not re-render on
the tick — the existing timeline row highlights still update only when App re-renders.

## Commands

```bash
npm run dev          # tsx server.ts — Express + Vite middleware + Socket.IO on :3000 (NOT plain `vite`)
npm run build        # generate-route-pages.mjs (SEO pages + sitemap) THEN vite build → dist/
npm run build:ssg    # build + prerender.ts (Puppeteer prerenders SPA entry points)
npm run lint         # tsc --noEmit  ← this is the only "test"/check; there is no unit-test suite
npm run verify:data  # validate core TRA/THSR JSON syntax and minimum collection sizes
npm run test:data-integrity # regression tests for validated atomic dataset replacement
npm run test:daily-timetable # round-trip tests for the compact per-date timetable format
npm run test:db-schema   # query_logs/feedbacks DDL in db/ vs the INSERTs in api/
npm run test:tdx-fallback # static miss: no per-OD fare call, one per-train call, a failure is empty and never fabricated
npm run test:gateway-cache # tdxGateway LRU cache stays bounded (server.ts holds it for the process life)
npm run test:tdx-transport # TDX fetch timeouts: token 8 s, data 15 s; a timed-out/failed call is 504/502 so the gateway serves STALE
npm run test:affiliates # affiliate data contract: validation, {crop} templating, slot ordering, SQL/query drift
npm run test:thsr-seats # 高鐵剩餘座位: board O/L/X vs OD Available/Limited/Full, Items→AvailableSeats, train-number zero padding
npm run test:tra-line-transfers # 台鐵支線轉乘站 vs TDX LineTransfer snapshot and TRA station ids
npm run test:transfers # transfers.ts vs station coordinates: no TRA interchange missing, no dead keys, 左營≠新左營
npm run test:metro-board # arrivals-board rules: direction by service pattern, branches, today's ServiceDay only, 即時 vs 表定
npm run test:metro-crowd # typical-crowding model: routing, hour spill, per-train levels, encoding, lookup
npm run test:metro-route # 站到站: transfer counting (迴龍→蘆洲 changes at 大橋頭), legs without a timetable, trains past the S2S line end, all-pairs travel times, 高雄輕軌 ring
npm run test:bus-routes # 轉乘公車: favourites pinned first, 更多公車路線 = routes only other nearby stops serve, nearest stop wins
npm run test:offline-snapshot # 查不到就退回同一查詢的真實快照，來回票缺一邊不覆蓋完整快照
npm run test:journey-groups # 規劃: routes → transport-kind tabs, fare only when every ride leg is priced, Taipei departure countdown, metro line names → line
npm run test:train-position # 列車位置推算: 待發/進站/停靠/行駛/抵達, delay shift, 跨午夜 24~27 h scale, captions
npm run test:bus-data # 公車: snapshot encode/parse round trip, places and road sides, search fold, canonical ETA URLs, ETA statuses
npm run test:changelog # 功能更新記錄: real dates newest first, both languages, added → changed → removed
npm run test:youbike  # 單車: official/Taipei feed normalising, nearby/search(台=臺)/ids, 60 s cache, stale + Taipei fallback, HTTP contract
npm run test:honeypot # 蜜罐: scanner paths only (never a real page or dataset), bomb once per address, ban fails open
npm run test:ip-location # 網路位置: Vercel IP headers → lat/lon, missing/broken → nothing (never a default), never CDN-cached
npm run test:request-savings # 1-day browser cache on icons + /data/ only, favicon.ico exists, /api/log browser-side dedup matches the server's key
npm run fetch-data       # tsx scripts/fetch-tdx-data.ts — pulls fresh TDX static rail data into public/data/ (--skip-fares / --fares-only)
npm run fetch-daily      # same script, --daily-only: just the incremental daily-timetable step (see below)
npm run fetch-fares      # same script, --fares-only: just TRA/THSR ODFare snapshots
npm run fetch-bus-data   # tsx scripts/fetch-tdx-bus.ts — 公車 stop/route snapshot per city, skipped when TDX DataVersion is unchanged (--force refetches)
npm run fetch-metro-data # tsx scripts/fetch-tdx-metro.ts — same, for the 7 metro/LRT systems (public/data/metro_*, supports --skip-fares / --fares-only)
npm run build-metro-floor # regenerate the hardcoded metro-station fallback list (see Metro section)
npm run build-trtc-platforms # regenerate the hand-made 台北捷運 platform table from zh.wikipedia (see Metro section)
npm run build-metro-crowd # monthly: historical ridership → typical crowding per segment/hour (see Metro section)
npm run probe-metro   # tsx scripts/probe-tdx-metro.ts — inspect a live Metro TDX response shape
npm run probe-routing # tsx scripts/probe-routing.ts — inspect a live MaaS Routing response shape
npm run seo:verify     # node scripts/verify-seo.mjs
npm run seo:audit-meta # node scripts/audit-page-meta.mjs — missing/duplicate/over-long meta across public/
npm run bundle:verify  # node scripts/verify-bundle.mjs — asserts dist/ chunk count + size budget after build
npm run seo:external-targets # prints prod URLs for manual PageSpeed/Search Console checks
npm run preview      # vite preview (serves dist/)
```

There is no linter beyond `tsc`; targeted data-integrity tests use Node's built-in test runner via `tsx`.

## The core architectural pattern: static-data-first, live-API fallback

This is the single most important thing to understand. The app does **not** hit the live API for
normal searches. Instead:

1. Large TDX datasets are **committed into `public/data/`** (stations, full general timetables,
   fares). `src/lib/api.ts` getters (`getTRATimetableOD`, `getTHSRTimetableOD`, `getTRAODFare`,
   `getTRATrainTimetable`, …) fetch these static JSON files and **filter in-browser** by
   origin/dest/day-of-week.
2. Only if the static file is missing/unreadable does a getter fall back to `fetchTDXApi()` — the
   live proxy path.
3. `fetchTDXApi()` rewrites a full TDX URL → `/api/tdx/*` (relative proxy), with an in-memory
   request cache + in-flight dedup. On error it returns the last cache, else `[]`.

**Never show simulated data.** There is no mock layer: a failed source shows 「無資料」 or nothing, and
real but older data (cache, STALE, snapshot) is fine. Do not add fabricated readings of any kind,
including placeholder trains, stops, fares, live minutes, bus stops or weather. A hardcoded list of
real stations (the metro floor) is not simulated.

So: timetable/fare logic lives client-side in `api.ts`; the network layer is a last resort.

### Two-week daily timetables layered over the weekly general timetable
`GeneralTrainTimetable` only describes a **one-week** service pattern (`ServiceDay`), so it misses
extra trains, cancellations and retimes. On top of it the fetch script keeps a **14-day** window
(`DAILY_WINDOW_DAYS` in `src/lib/dailyTimetable.ts`) of TDX daily timetables in
`public/data/tra-daily/<YYYY-MM-DD>.json` and `public/data/thsr-daily/<YYYY-MM-DD>.json`.
- Those files use a **compact format**, not the raw TDX response: station names (recoverable from
  the station dataset) are dropped and each stop becomes `"stationID,arrival,departure[,1]"`. Raw
  TRA daily data is ~3.3MB/day → ~46MB of new git blobs per refresh; compact is
  ~0.55MB/day (~7.8MB for both rails), and the client downloads one date instead of the 3.5MB
  weekly file. Encoder: `scripts/tdx-daily-timetable.ts`; decoder: `src/lib/dailyTimetable.ts`;
  the format is pinned by round-trip tests in `scripts/daily-timetable.test.ts`.
- `getTRATimetableOD` / `getTHSRTimetableOD` / `get*TrainTimetable` try the daily file for the
  requested date first, then fall back to the weekly general timetable (dates beyond the window,
  or a missing/thin daily file), then the live proxy — so the fallback chain grew by one layer.
- A daily file is only trusted if it parses **and** carries at least `DAILY_MIN_TRAINS` trains
  (TRA 300 / THSR 50); otherwise both the fetch script and the client ignore it. Dates TDX has not
  published yet are skipped, never written thin, and old dates are pruned on each run.
- **The window is updated incrementally, once a day** (`planDailyFetch` / `dailyDatesToKeep` in
  `scripts/tdx-daily-timetable.ts`, pinned by `npm run test:daily-timetable`). A run fetches only the
  dates after the newest existing snapshot, up to the last pickable date (today + 13) — normally one
  day: newest 10/31 → fetch 11/1. It then keeps the 14 days ending at the newest snapshot (→ deletes
  10/18) and also drops anything before today (the client never requests a past date). A missed run,
  a late TDX publication or an empty directory is caught up the same way. On the first date TDX has
  not published it **stops** rather than skipping ahead, so the files stay contiguous and the next run
  resumes from that date; until then the last pickable dates fall back to the weekly general
  timetable. **An existing snapshot is never re-fetched**, so a retime or cancellation TDX publishes
  for a date after its snapshot was taken is not picked up. Only about two weeks live in the tree;
  because the snapshots are highly repetitive, git packs each day's commit down to very little.

### Data refresh pipeline
`scripts/fetch-tdx-data.ts` regenerates `public/data/`. Non-obvious details baked in:
- TDX **force-gzips large responses without a `Content-Encoding` header** — the script detects gzip
  by magic bytes (`0x1f 0x8b`) and decompresses manually.
- TRA `ODFare` full set is ~535MB (> GitHub's 100MB limit), so it is **streamed and split by
  `OriginStationID`** into `public/data/tra-fares/{id}.json` (~2MB each, lazy-loaded per origin).
- `.github/workflows/fetch-tdx-data.yml` runs every day at 05:00 Taipei. Most days it runs
  `npm run fetch-daily` (`fetch-tdx-data.ts --daily-only`: the incremental daily-timetable step
  above, nothing else); on Taipei days 5, 9, 13, 17, 21, 25, 29 it runs `regular` (`npm run
  fetch-data -- --skip-fares`: stations, weekly timetables, daily step); and once a month on Taipei
  day 1 it runs the full `npm run fetch-data` (adding TRA/THSR ODFare). A manual dispatch defaults
  to full (and also offers `regular`, `fares`, `daily`). It commits changed data, and the commit
  triggers a Vercel redeploy. **Data freshness is a deploy artifact, not runtime.** Its change
  detection uses `git status --porcelain` (not `git diff`) because each run adds and prunes whole
  daily-timetable files, and `git diff` cannot see untracked ones.

## Dual runtime: Vercel vs. local Express

The app runs in two different server environments, and code branches on which one it's in:

- **Production (Vercel):** static SPA + serverless functions in `api/` (`proxy.ts`, `log.ts`,
  `feedback.ts`, `youbike.ts`, `geocode.ts`, `gate.ts`, `ip-geo.ts`, `affiliates.ts`,
  `affiliate-event.ts`, `assistant.ts`). `vercel.json`
  rewrites `/api/tdx/*` → `/api/proxy` and everything non-`/api/` → `/index.html`.
- **Local dev (`server.ts`):** Express serves Vite in middleware mode AND runs a **Socket.IO**
  server that polls TDX LiveBoard every 30s and pushes `delay-update` events to subscribed station
  rooms. Vercel serverless **cannot** hold persistent sockets, so `App.tsx` detects serverless
  hosts via a hostname regex (`*.vercel.app|*.netlify.app|…`) and sets `socket = null`. **The
  realtime-delay push feature only works on the self-hosted Express server.**
- The TDX proxy logic is **duplicated** in `api/proxy.ts` (Vercel) and `server.ts` (local) — keep
  them in sync when changing proxy behavior.
- Vercel functions (`/api/youbike`, `/api/log`, …) don't run under `vite dev`. `vite.config.ts`
  ships a dev-only middleware plugin (`youbikeDevApi`) so `/api/youbike` works locally; query
  logging is simply skipped on `localhost`.

### The proxy injects credentials and works around TDX quirks
Both proxies: cache an OAuth token, attach `Authorization: Bearer`, cache responses with
path-specific TTLs, and serve stale cache on 429/5xx. Critical gotchas encoded there:
- **Forward the original `$`-containing OData query string unencoded.** `URLSearchParams.toString()`
  encodes `$`→`%24`, which TDX's WAF rejects as invalid OData (404/429). The cache *key* is
  normalized/sorted, but the *outbound* URL uses `urlObj.search` verbatim.
- `*/LiveBoard` paths are rewritten to known-good versions.
- **Rail alerts were removed on purpose (ADR-0003, 2026-11-05).** There is no banner, no 「今日停駛」
  ticket state and no `TRA/Alert` call, so a same-day cancellation is not flagged. The gateway
  answers `Rail/{TRA,THSR}/Alert` with `403` before any token or upstream call, because tabs running
  an older bundle keep asking. Do not re-add it without being asked.
- **TDX quota scales with distinct URLs, not visitors, only because of the CDN.** Cacheable
  responses (2xx, and 404 capped at 5 min) carry `Vercel-CDN-Cache-Control: max-age=<remaining
  in-memory TTL>`, so the CDN never holds data longer than the gateway would. Vercel never
  CDN-caches a request carrying `Authorization`, which is why the browser sends its gate ticket
  as `X-Gate-Ticket` (ADR-0005 amendment) — moving it back silently returns every request to
  the per-instance cache. STALE fallbacks and errors are never handed to the CDN.
- A per-station Metro LiveBoard query (`$filter=StationID eq '…' [or …]`) is answered by fetching
  the operator's whole `LiveBoard/{sys}` once and filtering it in the gateway, so every station
  shares one upstream call per system per TTL. Any other query shape is forwarded untouched.
- TRA live endpoints (`v2/Rail/TRA/LiveBoard` and `v2/Rail/TRA/LiveTrainDelay`) both carry a
  **150 s** gateway/CDN TTL (exceeding `RAIL_LIVE_POLL_MS` = 120 s and browser TTL = 60 s so polls
  and overlapping visitors hit the CDN instead of missing on every 2-minute tick). `getTRALiveBoard`
  fetches the single shared whole-network `v2/Rail/TRA/LiveBoard` URL (~289 KB, ~25 KB on the wire)
  and filters `StationID` client-side so Vercel's CDN shares one entry across every TRA station and
  all Function instances; `tdxGateway.ts` also retains per-station `TRA/LiveBoard/Station/{id}` filtering
  from the same whole board (never falling back to per-station calls) for `server.ts` / compatibility.
  TDX refreshes the board once a minute (at :04) and bills by call. The TDX spec for `v2` LiveBoard
  has **no `Platform`** (only `v3/Rail/TRA/StationLiveBoard` does), so `liveBoardDetails[…].Platform`
  is empty and the UI shows `--`. The poll (`src/lib/railLivePolling.ts`) stops for hidden tabs,
  non-TRA tabs, past midnight, during the Taipei overnight gap (`01:00–04:00`, almost no stops; it
  ends at 04:00 because trains leave from about 04:20), and after **10 idle minutes** (resuming on
  interaction).
- **Polling limits in the browser do not bind an open tab.** There is no version check by default and a
  tab never gets a new bundle, so one forgotten tab can spend hundreds of TDX calls a day. `/api/gate`
  therefore stops renewing tickets after 6 hours of continuous use, kept in the signed `tr_gate_chain`
  cookie (ADR-0005 amendment). A page load restarts the chain with `X-Gate-New-Page: 1`, which older
  bundles never send, and a refused page stops all live calls behind `ReloadPrompt`. Bump
  `LIVE_CLIENT_VERSION` (`src/lib/liveClientVersion.ts`) only when open tabs must stop; it is
  deliberately not the commit SHA, because the daily data deploy would interrupt every open tab.
- **Honeypot and proof of work (ADR-0006).** Scanner paths (`TRAP_REWRITE_SOURCE` in
  `src/lib/honeypot.ts`: `.env`, `*.php`, `wp-*`, `.git/`, `/admin-backup/` …) rewrite to `api/trap.ts`
  before the SPA catch-all: a fake `.env` (or the `HONEYPOT_ENV_FILE` canary), a fake listing at
  `/admin-backup/` (robots.txt Disallow + a hidden nofollow link), and a 1 MB → 1 GiB gzip bomb once per
  address per 24 h. Hits go to `honeypot_hits` (`db/honeypot_hits.sql`) and `/api/gate` gives that
  address no ticket for 24 h — live data only, never the pages, because of carrier NAT. `/api/gate`
  also requires a solved SHA-256 challenge (`gatePow.ts` / `powSolver.ts`, 16 bits, 20 for a fast
  minter), handed out with each ticket. Never answer suspected abuse with fabricated transit data.
  `npm run test:honeypot`, `npm run test:gate-ticket`; edge rate limits in
  `docs/vercel-firewall-rate-limit-guide.md`.
- `v3/Rail/TRA/DailyTrainTimetable/TrainNo/{no}?$filter=TrainDate eq '…'` is not a TDX route: it
  answers 404 even for a train that runs that day. The gateway answers that URL from the whole-day
  `DailyTrainTimetable/TrainDate/{date}` (TTL 1 h, ~4 MB held in instance memory, one train sent to
  the browser), so `getTRATrainTimetable`'s last-resort path costs one call per date per instance per
  hour, not per train. The whole day stays out of the CDN; only each train's filtered answer reaches it.

## TDX data shape gotchas

- **TRA and THSR have separate, colliding StationID numbering.** Both reuse `"1000"`, `"1020"`,
  etc. for different cities. Anything keyed by station must disambiguate by transport type:
  `transfers.ts` keys by **Zh_tw name**; `platformStrategy.ts` uses a `"1000-TRA"` suffix.
  The same applies to the URL: a search writes `?transport=train|hsr&fromId=&toId=`, so `fetchStations`
  and `hasDeepLinkedRoute` honour URL station params only when that `transport` matches the current one
  (`urlStationParamsApply`) — otherwise 台鐵 臺北→板橋 (1000→1020) became 高鐵 台北→桃園 after a tab switch.
  `switchMainTab` clears the rail form only when the transport actually changes; coming back to the same
  rail tab from 捷運／公車／單車／規劃 keeps the form and results (the transportType effect does not rerun,
  so a cleared form was never refilled).
- **TDX v2 vs v3 differ structurally** (`DailyTrainInfo` vs `TrainInfo`, envelope keys). `api.ts`
  normalizes via `mapV3ToOD` / `mapV3ToTrainTimetable` / `unwrapArray`, and typically tries v3 then
  falls back to v2.
- **THSR has no LiveBoard endpoint** (404). `getTHSRLiveBoard` returns `[]` by design — don't "fix" it to call the API.

## Metro (捷運) support

`src/lib/metro.ts` layers over TDX `/v2/Rail/Metro/...` for 7 operators (`METRO_SYSTEMS` in that
file: TRTC/NTMC/TYMC/TMRT/KRTC/KLRT/NTDLRT). It follows the same static-first pattern as rail, but
per-system: `scripts/fetch-tdx-metro.ts` writes weekly snapshots to `public/data/metro_<sys>/`
(`.github/workflows/fetch-tdx-metro.yml`, Sunday 03:00 Taipei; `ODFare` runs monthly on the first
Sunday via `--skip-fares` on other weeks).
Key differences from TRA/THSR:
- There are no OD train numbers. A same-line "journey" is fare (static `ODFare` snapshot) plus a
  travel-time/stop list computed from the static `S2STravelTime` snapshot; a cross-line trip is
  `computeMetroRoute` (legs and transfers) plus `buildMetroRouteDepartures`, which chains each boarding
  station's timetable.
- **文湖線 and 台中捷運 have no StationTimeTable, so no `BR*.json` / TMRT station files.** A cross-line
  trip through such a leg still lists the first leg's real departures: `buildMetroRouteDepartures`
  gives that leg and every later one null clock times (which train connects is unknown), the card says
  「依現場班次」, and the total is 「約 N 分鐘＋候車」 from S2STravelTime + transfer walk. A first leg
  without a timetable lists nothing and shows the route. The only headway shown is TDX's published
  one (`frequency.json`); never fill the gap with an invented one.
- **桃園機捷 and 高雄輕軌 publish S2STravelTime as every station pair, not adjacent stops.** Each RunTime
  is cumulative, so summing rows gave A1→A21 14 hours; `allPairsJourney` reads the pair's own row.
  高雄輕軌 is a true ring: a self-loop row (C1→C1) marks it, each pair has a row for each way round, and
  every train is signed to C1, so the terminus says nothing about direction. There the journey takes
  the shorter way and `Direction` decides (0 = 順行, ids climbing, matching `platforms.json` and the
  timetable gaps; pinned by `npm run test:metro-route`). A trip across C1 also needs
  `keepRingContinuations`: trains stop running through after C1's last departure that way. The
  arrivals board takes `ring` (`isRingLine`): Direction splits timetable rows, `TripHeadSign`
  (順行方向／逆行方向) splits LiveBoard rows, and headings name the next stop.
- **桃園機捷 TrainType is 1 普通 / 2 直達; every other system sends 0.** Each type is its own
  S2STravelTime entry, so `ridesByTrainType` keeps per-type stops and times, and an express is not
  listed for a stop it skips (A1→A2).
- **淡海輕軌 has no S2STravelTime** (TDX: `NTDLRT` not accepted). `npm run build-metro-s2s` derives
  `s2s.json` from the station timetables along `stationofroute.json` (a Y forking at V09), and the
  fetch script reruns it.
- **TDX endpoints only accept some operators (`TDX_ENDPOINT_SYSTEMS`, from TDX's own 400 messages).**
  Never call one for the rest: a 400 is a spent call that nothing caches, and LiveBoard, LivePosition
  and Alert run on every board poll. `LivePosition` is 高雄輕軌 only, so 全線動態 shows live trains
  there alone; 新北捷運, 台中捷運 and 淡海輕軌 have no `LiveBoard`, so their boards are timetable or
  empty. Operators post a 「正常營運」 row while nothing is wrong; `parseMetroAlerts` drops exactly that row.
- **新北捷運's lines meet only through 台北捷運.** `metroPartnerSystem` lets 三鶯線↔環狀線 route over
  台北捷運 lines; `metroLineOwner` gives those legs their label and colour. There is no through fare in
  the data, so such a trip shows 尚無票價資訊.
- `frequency.json` (TRTC, TMRT) is TDX `Frequency`, snapshot only: `metroHeadwayAt` gives the
  「現在約 N 分一班」 line beside a leg with no timetable.
- Station/S2STravelTime/LineTransfer are the main source of TDX 429s (Station is fetched for all 7
  systems on every page load, for geolocation), so they're served from the static snapshot rather
  than live — a 429 leaves nothing to return, which would otherwise silently break every
  cross-line search. LiveBoard stays live. `ODFare` is static too:
  `fares/<origin>.json` holds every row TDX has, so a pair missing there has no fare, and
  `fares/index.json` lists the origins that do (新北捷運 LB* has none; TDX answers `[]`, so 72 % of
  NTMC pairs used to spend a live call each to learn that). `getMetroODFare` goes live only when the
  snapshot itself is unreadable.
- `scripts/build-metro-station-floor.mjs` generates a **hardcoded** minimal station list
  (`npm run build-metro-floor`) used only as an offline safety net when TDX 429s collapse the live
  station list to nothing — it's a floor, never shown once the live/static list loads.
- Quick "does a transfer exist here" data lives in `transfers.ts` (keyed by Zh_tw station name,
  shared with TRA; TRA names as TRA spells them — 臺北 — and THSR stations as 高鐵 + THSR name). Its
  coverage is pinned by `npm run test:transfers` against the committed station coordinates: every TRA
  station within 300 m of a metro / light-rail / THSR station must have an entry, and every key must be a
  real TRA or 高鐵+THSR name. TDX `v3/Rail/TRA/StationTransfer` was checked once (2026-10-22, snapshot in
  `scripts/tra-transfer-snapshot/`, `scripts/fetch-tra-transfers.ts`): its structured fields list only
  parking and taxi, so it is a checklist, not a source of line names. TRA line-to-line (支線) transfers —
  二水 西部幹線 ⇄ 集集線, 瑞芳 東部幹線 ⇄ 深澳線 … — are a third, separate dataset: `src/lib/traLineTransfers.ts`
  (TDX `v3/Rail/TRA/LineTransfer`, keyed by **TRA StationID**, pinned by `npm run test:tra-line-transfers`). Those
  TRA stops get the 「轉乘指南」 button too, and `TransferMapModal` appends a same-station card from
  `getTraLineTransferCards` (stay inside, platform note, TDX minimum transfer time; no floor plan, so the 樓層動線
  section hides). They stay out of `transfers.ts`, whose generated fallback card tells riders to exit and tap in; the rich walking-directions/floor-guide modal (`TransferMapModal.tsx`,
  `getDetailedTransfers`) is a separate, hand-authored dataset for specific interchange stations —
  don't conflate the two when adding a new transfer point.
- **Line grouping comes from the StationID prefix**, not from a TDX line endpoint
  (`groupMetroStationsByLine` / `metroLineCodeOf` in `metro.ts`, used by the station picker).
  Metro StationIDs are line-scoped — 台北車站 exists twice, as `BL12` and `R10` — so the letter
  prefix is an exact grouping key and the number orders stations along the line, which
  `S2STravelTime` cannot do reliably (TYMC publishes all-pairs segments, KLRT omits `LineNo`).
  Branch/extension prefixes are folded into their parent line by `EXTENSION_PREFIXES`
  (KRTC `RK1` 岡山車站 → 紅線, `OT1` 大寮 → 橘線); add new ones there, not in the UI.
  `METRO_LINE_COLORS` is a display aid only — every swatch is paired with the line name from
  `metroLineLabel`, so an unknown code degrades to a slate dot rather than losing meaning.
- **Station-to-station results are coloured by the line ridden, not the origin station**
  (`lineStyleOf` in `MetroSearch.tsx`): an interchange belongs to several lines, and a cross-line
  trip is several colours (the progress bar is split per leg). App chrome — tabs, the search
  button, the summary header — stays cyan; a line colour as the primary would put white text on
  環狀線 yellow and make 淡水信義線 red read like the 進站中 / alert red.
- **The whole 站到站 page uses the arrivals board's visual language** — the form is one white
  header card (stations, search button, 常用路線 row), the results summary is the same card (trip,
  line pills, fares) rather than a gradient hero, and result cards reuse the board's direction-card
  layout (line-colour arrow disc + 「往 X」, big time, `LivePill` exported from
  `MetroArrivalsBoard.tsx`). Every result time is labelled 「表定」. Keep the two segments visually
  one product when changing either.
- **到站看板 (arrivals board)** is the metro tab's default segment, beside 站到站. It shows the
  current origin station (auto-located, or picked / saved by the rider) on every line serving it,
  two directions each. Logic is in `src/lib/metroBoard.ts` (pure, `npm run test:metro-board`); the
  view is `src/components/MetroArrivalsBoard.tsx` (presentational); `MetroSearch.tsx` fetches and
  polls. The board is portaled into `#metro-results-mount` below the search card (the search card
  then holds only the 到站看板/站到站 toggle) and reports itself as active results so the hero
  compacts — nested inside the white search card it no longer matched the design.
  **全線動態** (`src/components/MetroLineMap.tsx`, opened from the board's route button or by
  tapping the line strip) lists a whole line top-to-bottom with the last station on top, live
  LivePosition markers from `lineTrains()` (▲ toward the top terminus, ▼ toward the bottom; TDX
  publishes LivePosition for 高雄輕軌 alone, so elsewhere the list has no train markers) and
  transfer pills; tapping a station switches the board to it. It reuses the board's poll — no
  extra requests.
  **後續班次** (`src/components/MetroDepartureSheet.tsx`, opened by tapping a direction card) lists
  `BoardDirection.upcoming` — live trains first, then timetable trains at least 2 minutes after the
  last live one, each labelled — plus today's first/last train. First/last use
  service order (a departure before 03:00 belongs to the previous evening), so 00:20 is the last
  train, not the first. Direction is decided by where the train's terminus sits on the line, not TDX's
  `Direction` code. Every time is labelled 「即時」 (LiveBoard) or 「表定」 (static timetable) —
  a failed Metro LiveBoard is empty, so a 429 degrades to the
  timetable instead of fabricated live minutes. LiveBoard minutes are whole minutes, so the board
  never renders seconds or a flip-clock countdown.
- **Branch lines are several S2STravelTime entries under one lineId** — 中和新蘆線 is 迴龍↔南勢角
  and 蘆洲↔南勢角, 淡水信義線 adds 北投↔新北投, 松山新店線 adds 七張↔小碧潭. No train runs from one
  branch onto the other, so `computeMetroRoute` ends a leg wherever no single entry covers the
  segments ridden so far and records a `sameLine` transfer (0 s walk, 「同線換車」): 迴龍→蘆洲 is one
  transfer at 大橋頭, not a direct ride. The board and 全線動態 use the same entries
  (`buildLinePatterns` → `buildLineShape` in `metroBoard.ts`): headings name every branch end
  (大橋頭 「往 迴龍／蘆洲」), the strip stops at a fork, and branches are drawn as their own
  section. StationID order alone chains 迴龍 onto 三重國小 — only use it as the fallback when
  S2STravelTime has no usable chain (TYMC's all-pairs data).
- **S2STravelTime can lag the station list.** R01 廣慈/奉天宮 is in `stations.json` and in
  timetables (trains terminate there) but has no segment, so no route or travel time can be
  computed to or from it; 站到站 says so explicitly instead of 「查無路線」, and `buildLineShape`
  extends the pattern ending at 象山 so the board still gives 廣慈-bound trains a direction.
  `buildMetroDepartures` does the same through `isPastLineEnd`: every southbound train there is
  bound for R01, so without it all 象山-direction trips list nothing. Only a station no S2STravelTime
  entry covers qualifies, or O54 蘆洲 would read as past O21 迴龍.
  Never fill the gap with invented run times.
- **台北捷運 platform numbers are a hand-made table, not TDX.** TDX `StationPlatform` only has KLRT,
  so `scripts/build-trtc-platforms.mjs` reads each station article's 車站樓層 table on zh.wikipedia
  (「一月台 … （R12 雙連）」) into `public/data/metro_TRTC/platforms-manual.json`, which
  `getMetroStationPlatform` loads when there is no TDX `platforms.json`. Its `DestinationStationID`
  is the **next station**, not the terminus, so match a platform by direction (`boardDirOf`, or the
  travel side of `lineStopIds` in 站到站), never by terminus id. One direction can have several
  platforms (北投 往淡水 1 / 往新北投 4 → 「1/4 號月台」). An unmatched platform shows nothing — never
  fall back to the first row. Review the script's coverage report before committing a regenerated
  table; platform numbers rarely change, so it is not part of the scheduled fetch.
- **「此時段通常」 typical crowding is historical, not live.** TDX has no per-car crowding for any
  metro: its rail spec has no crowding field and no `TrainLiveBoard` route (TRTC and NTDLRT both
  answered 404). The app used to poll that route for per-car bars that could never appear. So
  so `scripts/build-metro-crowd.ts` (monthly, `.github/workflows/fetch-metro-crowd.yml`) streams
  臺北捷運各站分時進出量統計 (data.gov.tw 128506, ~300MB/month of hourly entry→exit counts), routes
  every flow over the network (`scripts/metro-crowd-model.ts`), and writes per directed segment
  ("R10>R11") a level 1–4 for each weekday / weekend hour to `public/data/metro_crowd.json` (~17KB).
  The board only looks a cell up (`typicalCrowdAt` in `src/lib/metroCrowd.ts`) — Taipei time, the
  hour the next train leaves, busiest neighbour at a fork — so it costs one static CDN file and no
  API calls. Levels are **relative to each line's own busy hours** (capacity is not in the data),
  normalised per scheduled train where station timetables exist and per hour for 文湖線, which has
  none. Riders are assumed to take the fastest route, and weekday holidays are detected by low
  ridership and folded into the weekend profile. It covers 台北捷運 + 環狀線 only and is
  always labelled 「歷史」 with its month and hour, so it never reads as a live figure. The build exits non-zero if an OD-file
  station name maps to no station; fix `resolveOdName`, never drop the name.
- Station timetable files (`public/data/metro_<sys>/<id>.json`) hold separate 平日 / 週六 / 週日
  rows for the same direction. `metroServesWeekday` filters to today's (Taipei) service day;
  `buildMetroDepartures` used to merge all three, listing each train up to three times.

## 公車 (Bus) tab

The fourth main tab (台鐵｜高鐵｜捷運｜公車｜單車｜規劃, `mainTab === 'bus'`, `?transport=bus`), violet. City
buses of 臺北、新北、桃園、臺中、高雄, all from TDX (owner decision). `src/components/BusSearch.tsx` (lazy;
its strings live in that chunk, not `i18n.ts`) and `BusMap.tsx` (Leaflet + EMAP like 單車). Map is the
default view with a 地圖/列表 toggle; screens: nearby places → stop page → route page, with a back stack.
- **Static, zero calls:** stops and routes come only from `public/data/bus/<City>.json`
  (`npm run fetch-bus-data`, encoder `scripts/tdx-bus.ts`, decoder `src/lib/busData.ts`, pinned by
  `npm run test:bus-data`). The file keeps each 站位 (TDX StationID) once, every StopUID, and every
  StopOfRoute record (sub-route × direction) as stop indexes; it is regenerated weekly by its own workflow,
  `fetch-tdx-bus.yml` (Wednesday 04:00 Taipei, manual dispatch with an optional `force`), and a city whose
  `DataVersion` is unchanged costs one small call. 臺北 and 新北
  load together (their routes cross the boundary); `busRegionsAt` picks files from the position. The
  map pins, the nearby list and the search never call TDX. **The gateway does not allow Route,
  StopOfRoute or Stop** — a live path would let any open tab spend quota on them.
- **Places and sides:** same-named poles within 250 m are one place; inside it, poles within 30 m whose
  buses leave the same way (60°) are one side, labelled by heading (往北). A pattern's last stop is not
  boardable (except loops), so a terminal shows only the other direction.
- **Live, shared URLs:** only an open stop page, route page or the 常用 list asks for
  `EstimatedTimeOfArrival` (`src/lib/busEta.ts`): a stop page is one URL per city,
  `$filter=StopUID eq '…' or …` with the StopUIDs sorted (≤ 40 per URL); a route page is
  `City/{City}/{RouteName}?$filter=RouteUID eq '…'`. The gateway (`busEtaQueryAllowed`) forwards only those
  shapes — never the unfiltered city ETA, which is megabytes per call — with a 60 s TTL that the CDN shares.
  Polled every 60 s while visible, stopped after 10 idle minutes.
- **Display:** whole minutes, 進站中 under 60 s, StopStatus 1 shows 「表定 HH:MM」 only when TDX gives
  `NextBusTime`, 2/3/4 are 交管不停靠／末班車已過／今日未營運, anything else 無資料. A failed refresh keeps
  the last reading labelled with its time; older than 5 minutes it is cleared to 無資料.
- **Route keypad** (`src/components/BusKeypad.tsx`, portaled to `<body>`): tapping the search box opens it
  in place of the phone keyboard (`inputMode="none"`); its keyboard key switches back, remembered in
  `tw-bus-pad` (default: keypad on touch screens). Every non-digit key comes from the data (`busKeypad`):
  coloured prefix keys 紅 藍 綠 棕 橘 小 … and a word row of what route names share (幹線、市民 …).
- **Favourites:** `tw-bus-stop-favs` (route + direction + StopUIDs), sorted by ETA in the list view —
  separate from `tw-bus-route-favs`, which belongs to the rail detail panel's 轉乘公車.
- **Query log:** `transport_type = 'bus'`, `active_filter` `nearby:<auto|locate>`, `search:<region|all>`,
  `stop:<region>` (origin = a StopUID of the place) or `route:<City>` (origin = RouteUID).

## 單車 (YouBike) tab

The fifth main tab (台鐵｜高鐵｜捷運｜公車｜單車｜規劃, `mainTab === 'bike'`, `?transport=bike`) shares 高鐵
orange by owner decision. `src/components/BikeSearch.tsx` (lazy) holds the state; `BikeMap.tsx` is a
Leaflet map (the `leaflet` dependency, only in this chunk) on 內政部國土測繪中心 EMAP tiles — OSM's
public tiles are not allowed as an app's main map. Map is the default view, with a 地圖/列表 toggle,
借車/還車 mode (pins show bikes or free docks), search over all 14 YouBike areas and 常用站 favourites
(`tw-bike-favs`).
- **Data:** `https://apis.youbike.com.tw/json/station-yb2.json` — YouBike's own site backend, not a
  documented open-data API, so it may change without notice. `createDockSource` caches it 60 s per
  instance (one upstream fetch per minute however many riders), serves a held snapshot as stale for up
  to 15 min, then falls back to data.taipei's Taipei-only feed (UI says so), then nothing. A feed
  thinner than `OFFICIAL_MIN_DOCKS` / `TAIPEI_MIN_DOCKS` counts as failed. It is not TDX, so it costs
  no TDX quota, but `/api/youbike` still sits behind the live gate.
- **Geolocation** follows the app's rules: App's live fix, then the recorded tap location, then the
  locate button. The tab never asks in the background (公車 likewise). The IP location (`ipLocation`
  prop from App) is used for one thing only: ordering **search** results when there is no position,
  with every returned `distance` nulled — a city-level point is never drawn as 「我的位置」, never
  centres the nearby list and never shows 「x 公里・步行 y 分」.
- **Map teardown:** both Leaflet maps are removed through `removeLeafletMap` (`src/lib/leafletTeardown.ts`).
  A tab switch can unmount them mid zoom animation, and Leaflet 1.9's 250 ms `_onZoomTransitionEnd`
  then threw `reading '_leaflet_pos'` on the removed map.
- **Layout (phone first):** no visible heading row (the selected tab names the page; an `sr-only` h2 stays),
  one locate button (beside the search box — no second one on the map), and in the map view the place and
  「即時 HH:MM」 ride on the map instead of a row above it. The map is sized by `useFillViewport`
  (`src/lib/useFillViewport.ts`) to end just above the bottom tab bar on the first screen (`100svh` minus `--tabbar-space`), so the nearby sheet is
  always visible; 公車 uses the same hook. There is no separate 「搜尋這個區域」 button: once the rider moves the map,
  the refresh button on the map turns orange and loads the area in view. A map resize is not a rider move. The list is compact rows: the deciding count in its own column, then name, the
  other count and bike types, distance; tapping opens address and actions.
- **Search ranking:** with a position, distance band first (`SEARCH_DISTANCE_BANDS_M`: 3 / 15 / 60 km), then
  name prefix > name contains > address, then distance — 「市政府」 from Taipei lists 臺北市政府 before 臺中's
  市政府(文心樓).
- **Polling:** 60 s while the tab is visible, stopped after 10 idle minutes.
- **Query log:** `transport_type = 'bike'` in `query_logs`, `active_filter` `nearby:<rent|return>:<auto|locate|area>`,
  `search:<area|all>` or `dock:<mode>`; logged once per place/query/dock after 2 s, never per poll.
  `origin_station_id` is the YouBike `station_no` (a search with no match logs `?<query>`).

## Door-to-door journey planning (MaaS Routing)

`JourneyPlanner.tsx` (lazy-loaded, full-screen modal or inline tab) plans arbitrary-point trips via
`getRouting()` in `api.ts`, which calls the TDX **MaaS Routing API** through the same
`/api/tdx` proxy. Results are one call (`top=10`), tidied and sorted client-side — `src/lib/journeyGroups.ts`, pure,
pinned by `npm run test:journey-groups` against shapes from live responses; never one call per tab. The live
response (checked 2026-11-13) has section types `pedestrian` / `pedestrian-station` / `waiting` / `cycle` /
`drive` (transport.mode `YOXI` = taxi) / `transit` (mode TRA, HSR, MRT, Bus; bus fare in `transport.fare`,
rail `fareTW` is 0), and repeats each trip once per mix of walk / bike / taxi at either end, padded with
0–3 s stubs. So `prepareRoutes` joins split walks, drops non-ride legs under 60 s and keeps one copy (the
quickest) of the same rides per tab; tabs are how the rides are reached — 大眾運輸 (walking only) / 單車接駁 /
計程車接駁, fastest time each, listed in that fixed order; the results open on the quickest tab (`fastestGroup`). Each route row shows time, clock range, fare (only
when every ride leg is priced — a partial sum would read as the whole price), a chip per leg (metro lines
coloured via `metroLineByName`, or a plain chip when the name does not match) and 「N 分鐘後從 X 發車」
from the first ride leg's own time — no headway or second departure, which the API does not give. The OAS leaves the per-leg `sections` object undocumented, so its shape was
captured by hitting the live endpoint once (`npm run probe-routing`, writes
`scripts/routing-sample.json`) — reconcile `legMeta()`/leg parsing in `api.ts` against that sample
if routing output looks wrong, don't guess field names.
- `api/geocode.ts` proxies OSM Nominatim (no key) so users can start/end a journey at an arbitrary
  place name, not just a station — response cached 1h server-side, requires a `User-Agent` header
  or Nominatim 403s.
- `api/youbike.ts` answers bike-share queries; logic is the pure `src/lib/youbikeFeed.ts`, shared by
  the Function and the dev middleware (see 單車 below). Without `mode` it keeps the old nearest-dock
  shape (`{ station }`, `null` beyond 1.5 km) for the rail detail panel's YouBike sub-tab.
- Both are Vercel functions with a matching dev-only middleware in `vite.config.ts`
  (`geocodeDevApi`/`youbikeDevApi`) so they work under `vite dev` too.

## SEO architecture

SEO is a first-class concern with dedicated build steps:
- `scripts/generate-route-pages.mjs` (runs in **every** `build`) reads the committed datasets,
  computes real stats (fastest time, weekday/weekend frequency, stops, fares), and emits
  self-contained static HTML landing pages to `public/routes/<transport>/<from>-to-<to>/index.html`
  plus JSON-LD, then overwrites `public/sitemap.xml`.
  - Pages carry the full weekday and weekend timetable for the OD (train number, type, times),
    printed from the committed weekly `GeneralTrainTimetable`. Frequency **must** be stated per
    `ServiceDay` group — a single "per day" figure folds weekend-only extras into the weekday count.
  - Pages must stay **script-free except for the Google tag**: the later-departures section uses a
    native `<details>`, and `verify-seo` fails the build if any external script other than
    `googletagmanager.com/gtag/js` appears. This zero-JS first paint is the only advantage these
    pages hold over the native timetable apps, which cannot appear in search.
  - The generated pages are standalone documents — they never load the SPA, so they do **not**
    inherit `index.html`'s `<head>`. Anything that must be on every page (the Google tag, and any
    future site-wide tag) has to be added to `generate-route-pages.mjs` as well, or it covers only
    `/` and `/en/` — 2 of the 430 sitemap URLs, and not the ones organic search lands on. GA4 read
    that gap as "property receiving no data". `verify-seo` now pins the tag, and a single
    measurement ID, across `index.html` and all 428 generated pages.
  - **`<title>` and meta description are length-budgeted per locale** (`MAX_TITLE` /
    `MAX_DESCRIPTION`: zh 34/84, en 62/158 characters). Google truncates by pixel width and a CJK
    glyph is about twice as wide as a Latin one, hence two budgets. Overflow is not extra keywords —
    it is text the searcher never sees, and an over-long description makes Google likelier to bin it
    and synthesise a snippet from the body instead. Each locale's metadata is written in that locale
    only; the zh description used to append an English restatement and spent half its budget
    duplicating what `/en/` already targets. Long-form prose lives in `intro` (the visible lead
    paragraph, unbudgeted) and hub pages carry `desc` (meta) separately from `lead` (visible). The
    generator renders every page, then aborts the whole run before writing anything if any page is
    over budget; `verify-seo` asserts the same budgets on the shipped HTML, and
    `npm run seo:audit-meta` (`scripts/audit-page-meta.mjs`) reports missing / duplicate / overflow /
    thin title, description, og and h1 tags across everything under `public/`.
  - Which ODs get a page: threshold expansion off `TRA_HUB_STATION_NAMES` covers TRA only, and
    `ROUTES_SEED` entries are always kept regardless of threshold — that is the hook for adding a
    route the thresholds exclude (short tourist runs, THSR ODs, return legs) — which is how THSR gets
    any coverage at all, and how a *return* leg gets a page (臺北→臺中 and 臺中→臺北 are separate
    queries with separate timetables, not duplicates). Build progress and the next 20 candidates,
    with the data behind each, are in `seo-audit-docs/ROUTE_PAGE_BACKLOG.md`.
  - **Internal linking is how route pages get crawled at all** — as of 2026-10 only 69 of 432
    sitemap URLs were indexed and most of the rest sat at "Discovered – currently not indexed"
    (`seo-audit-docs/GSC_ANALYSIS_2026-10-14.md`). So: the `/tra/` and `/thsr/` hubs list
    *every* route grouped by origin (never a top-N slice); related-route ties are broken by a
    per-page hash, not alphabetically (that starved `taipei-*` pages); and `FEATURED_ROUTES` is
    emitted to `src/lib/indexableRoutes.ts` (App.tsx footer) and between the
    `featured-routes:start/end` markers in `index.html`'s `<noscript>`, the homepage's only
    route links. A station's `aka` (左營 → 高雄, 臺中 → 烏日) is the name riders actually search;
    `akaInTitle` also puts it in the `<title>`/`<h1>`.
  - Pages state a **data-as-of date taken from the dataset's own `UpdateTime`**, not from
    `SITEMAP_LASTMOD` (that is the *page* modification date, i.e. build time — using it to describe
    the data overstates freshness, because the weekly timetables are refreshed only every four days).
  - **TRA fares are published** (verified 2026-07-30). The earlier rule here said not to, on the
    grounds that the dataset had unreliable distances/prices — that was a misdiagnosis. TDX ships
    one `ODFare` record per direction round the island and the consumer kept the long-way one, which
    is where figures like "Taipei→Taichung 711 km" came from; `pickShortestRouteFares` resolves it at
    the data layer. Post-disambiguation values match the operator's published tariff exactly
    (Taipei→Kaohsiung NT$994, Taipei→Taitung NT$936, Taipei→Hualien NT$583 after the 2025-06-23
    fare revision). Fares are joined to the timetable via `TrainInfo.TrainTypeCode` → `ODFare.TrainType`,
    so a page only lists fares for train types that actually run the route.
- **Every app tab has a static hub page** (`HUBS` in `generate-route-pages.mjs`: `/tra/`, `/thsr/`,
  `/metro/`, `/bus/`, `/youbike/`, `/journey/`, each in zh and en). The AI crawlers `robots.txt`
  welcomes do not run the SPA, so a tab without these static surfaces does not exist for them —
  公車 and 單車 shipped that way once. A new tab needs: a `HUBS` entry; `index.html` (description,
  `SiteNavigationElement`, FAQ JSON-LD, `<noscript>` nav); the App footer links, visible FAQ and
  `NON_RAIL_TAB_META` (per-tab `<title>`/description); `public/llms.txt`; and the About copy.
  `verify-seo` pins them (`HUB_SLUGS`). A hub's `faq` is printed and mirrored as FAQPage JSON-LD.
  The 公車 hub's per-city route / 站位 counts are computed from `public/data/bus/*.json` and dated by
  each file's own `updated`. The YouBike hub passes its own `citation` and `footerSource` (YouBike
  data is not TDX) and states no dock totals: there is no committed YouBike dataset to count.
- `scripts/prerender.ts` (the `:ssg` build) uses Puppeteer against `vite preview` to prerender the
  SPA entry points (`/`, `/en/`, `?transport=…`) for crawlers.
- **One set of head tags, and a canonical built from what the page is** (`getDynamicMeta` in
  `App.tsx`). `index.html` holds a static copy of every tag `<Helmet>` renders, for crawlers that
  do not run JavaScript. react-helmet-async v3 on React 19 only renders native tags, which React
  hoists into `<head>` without replacing anything, so each static copy is marked
  `data-static-head` and App removes the marked tags in a layout effect; before that every rendered
  page had two descriptions and two canonicals. Mark a tag only if Helmet renders it too
  (`verify-seo` checks both directions). The canonical never copies `location.search`: a searched
  or deep-linked rail route → its static route page, or `/?transport=&fromId=&toId=` when it has
  none; everything else, including every tab view and any `?utm_…`, → `/` (or `/en/`, decided by
  the URL path, not the UI language). A route counts only after a search or a deep link — the
  rail form is pre-filled 臺北→高雄 on load, which once titled and canonicalised the homepage as
  that route. `HOME_META.zh.title` must equal `index.html`'s `<title>`.
- In `App.tsx`, `react-helmet-async` manages canonical/hreflang tags, and `INDEXABLE_ROUTE_PATHS`
  maps `transport:fromId:toId` → the canonical static route page so deep-linked searches point at
  an indexable URL. `index.html` carries the base meta/JSON-LD; the strict CSP now lives on the
  **response header** in `vercel.json` (mirrored by `server.ts`, which reads it from there), not in
  a `<meta>` tag — `scripts/security-headers.test.ts` fails if a CSP meta reappears, because a dual
  CSP intersects in the browser and historically reintroduced `unsafe-eval`. New external origins
  (scripts, fonts, `connect-src`) must be added to that header.

## Client-side "intelligence" libs (all localStorage-backed, SSR-guarded)

- `delayReliability.ts` — records observed delay samples per train and blends them with heuristics
  (east-line stations `7x/8x`, cross-line 自強, peak hours) into a reliability score/badge.
- `offlineSnapshot.ts` — snapshots search results to localStorage so the app shows a
  next-departure countdown offline (the app's "offline mode"; there is no service worker — the
  `vite-plugin-pwa` dep is unused and `public/manifest.webmanifest` is a static file). The getters
  return `[]` on failure rather than throw, so `fetchTimetable` also falls back to the same search's
  snapshot when a result is empty (`findFallbackSnapshot`), which means a route that truly has no
  trains that date can show an older snapshot; the banner names its time. `saveSnapshot` skips a
  round trip missing a leg, so a failed search cannot overwrite a complete snapshot.
- `searchIntentCommit.ts` — `recentSearchStep` sequences a recent-search click: switch transport,
  wait for that transport's stations (`stationsTransportRef`; TRA and THSR StationIDs collide), fill
  the form, then search. That effect must stay **after** the one clearing `hasSearched` on a station
  or date change: both run in one commit and the later one wins, so the other order ran the search
  and never showed its results.
- **The app never prompts for location on its own (2026-11-16).** `localStorage` cannot suppress the
  browser's native prompt once `getCurrentPosition` is called, so the only background call is when
  `queryGeoPermission()` is exactly `'granted'` (no prompt possible): `App.tsx` then locates silently
  (`locateOrigin(false)`). `'prompt'`, `'unknown'` and `'denied'` never call it, on any tab — 單車 and
  公車 used to ask once themselves and no longer do. The native prompt appears only when the rider taps
  an icon-only locate button (beside 搜尋時刻, beside 查詢捷運資訊, in the 到站看板 header, beside the
  公車／單車 search box, and beside 規劃路線 — where the origin becomes 目前位置, not a station). A tap
  passes `maximumAge` 0 to `requestGeolocation` — the 5-minute default is for the load-time fix only;
  on a tap it returned a position several metro stations stale. `_rl_geo_pref` is still written
  (`'granted'`/`'denied'`) but no longer decides whether to ask; old `'prompted'` values are harmless.
  **Origin pre-fill order** without a live fix: the **recorded location** (`getSavedLocation`,
  `_rl_geo_saved`), then `getCachedNearest` (last located station ID, per `train`/`hsr`/`metro`
  scope), then the device's **network location** (`src/lib/ipLocation.ts`, `npm run test:ip-location`):
  `GET /api/ip-geo` (Vercel Function, mirrored in `server.ts`) returns Vercel's
  `x-vercel-ip-latitude/longitude/city` — city level, often wrong on mobile carriers — with
  `Cache-Control: private, no-store` (it is per visitor; the CDN must never share it) and 204 when the
  headers are missing (always locally). The client fetches it once per tab (`sessionStorage`
  `_rl_ip_geo`), only when there is no recorded location, no deep link and no granted permission (or
  the silent fix failed). The IP point is held apart from GPS on purpose: it is not `geoCoords`, never
  written to `_currentGeo`, `_rl_geo_saved` or `_rl_geo_nearest`, shows no distance, and is not used by
  公車／單車. 台鐵／高鐵 take the nearest station within 150 km of it, 捷運 within 50 km, and a 到站看板
  station pre-filled from it is logged `board:<SYS>:ip`. The recorded location is written **only by a
  locate-button tap** in 台鐵／高鐵 (`locateOrigin(true)`), 捷運 (`locateHere`), 公車 or 單車 — each tap
  overwrites it, background auto-locate never does. It is the tap's raw coordinates plus `accuracy`,
  shared by every tab; it is a fallback only (a live fix always wins) and never goes into
  `_currentGeo`. Query logs read `getLogGeo()`: this visit's live fix (`_currentGeo`) when the browser
  had granted location, otherwise the recorded tap location — so a logged
  `geo_latitude`/`geo_longitude` may be up to 30 days old; the table has no column saying which. The
  IP position is never sent as `geo_*`; `/api/log` already stores it in `latitude`/`longitude` from
  the same headers. Both caches have a 30-day TTL, which must stay well above Safari's ~24 h grant.
  Background auto-locate does not put the locate button into `requesting` state.
- `changelog.ts` — 功能更新記錄, hand-written for riders (not localStorage-backed): one entry per
  change a rider can see, dated by the Taipei day it went live, zh + en. Add an entry in the same
  commit as any rider-visible change; leave out quotas, caching, logging and refactors. It goes
  through i18next: an entry's two languages are written side by side (so neither can be forgotten)
  and `changelogBundle` turns them into the `changelog` namespace, which `ChangelogModal` registers
  when its lazy chunk loads — the entries stay out of the entry bundle. The dialog's labels are
  `changelog.*` in `i18n.ts`; dates are formatted by `Intl` in the current language.
- `recentSearches.ts`, `geo.ts` (nearest-station + geolocation), `platformStrategy.ts` (static
  platform-exit data); see the Metro section above for `transfers.ts` vs `TransferMapModal.tsx`.
- **There is no service worker and the app is not offline-capable in the PWA sense.** The
  `vite-plugin-pwa` dep is unused and nothing registers a SW, so `public/manifest.webmanifest`
  only makes the site installable — it does not cache the app shell. "Offline mode" means: if the
  tab is already open when the network drops, `offlineSnapshot` replays the last search from
  localStorage. Close the tab and it will not reopen offline. The FAQ copy in `index.html` and
  `App.tsx` used to claim PWA caching; say what the snapshot actually does, not more.
- `queryLogger.ts` → fire-and-forget POST to `/api/log`, which inserts into a
  **Neon Postgres** DB (`DATABASE_URL`). All logging is best-effort: failures and missing DB are
  swallowed and never block the UI; logging is skipped on `localhost` by a hostname guard inside
  `logQuery` (a `src/lib/logger.ts` carrying that guard, posting to a `/api/log-query` that never
  existed, was dead code and has been deleted — do not resurrect it). `/api/log` skips the INSERT
  when the same `session_id` already logged the same transport + origin + destination + `query_date`
  earlier that Taipei day (a `SELECT` before the INSERT, backed by `query_logs_session_idx`);
  `session_id` (`src/lib/sessionId.ts`, shared with feedback and affiliate events) lives in
  `localStorage`, so it survives new tabs and reloads; a missing or `'unknown'` session is never
  deduplicated. The browser applies the same key first (`src/lib/queryLogDedup.ts`,
  `_rl_log_seen`, marked only after a 2xx) so a repeat never invokes the Function; keep the two
  keys identical. The metro 到站看板 logs too (`MetroSearch.tsx`): once per board station after it
  has stayed 2 s (`BOARD_LOG_SETTLE_MS` — auto-location may swap the cached station for the live
  fix), never per poll, with no destination or trip type (NULL) and `active_filter`
  `board:<SYS>`, plus `:auto` when the station was auto-located rather than chosen by the rider, or
  `:ip` when it was only pre-filled from the network (IP) location.
  站到站 rows carry the bare system code. Because nothing surfaces a
  failure, a missing table looks identical to "no traffic" — so the DDL for every table this repo
  writes lives in `db/` (`query_logs.sql`, `feedbacks.sql`, `rail_audit_log.sql` against
  `DATABASE_URL`; `affiliates.sql` against `SUP_DATABASE_URL`) and `npm run test:db-schema` fails
  if a Function's INSERT drifts from the committed DDL.

## Affiliate / sponsored placements (second, separate database)

Sponsored travel links are **not** hardcoded — they come from a `affiliates` table that is
**shared across several unrelated projects**, per `docs/affiliate-integration-spec.md` (the
authoritative contract; that doc is written against a Next.js sibling project, so its file paths
are illustrative — the real files here are the ones below). Key consequences:

- **Two databases.** `SUP_DATABASE_URL` holds the shared `affiliates` table (written by *external*
  admin systems, not by this repo); `DATABASE_URL` holds this app's own data, now including the
  `Rail_Audit_log` impression/click events. When `SUP_DATABASE_URL` is unset, `/api/affiliates`
  returns `503 {offers: []}` and **must not** fall back to `DATABASE_URL`. Schemas:
  `db/affiliates.sql` (run against `SUP_DATABASE_URL`) and `db/rail_audit_log.sql` (against
  `DATABASE_URL`). `Rail_Audit_log` is written unquoted, so Postgres stores it as
  `rail_audit_log` — never reference it as quoted `"Rail_Audit_log"`, which would not resolve.
- **Rows are partitioned by `project_name`**, PK `(project_name, id)`. Other projects reuse the same
  `id`s, so every query must filter by `AFFILIATE_PROJECT_NAME` (default `taiwanrail`). Never query
  by `id` alone.
- **`categories` / `crops` / `{crop}` keep their contract names** even though nothing here grows
  vegetables. Local meaning: `categories` = transport context (`all`/`train`/`hsr`/`metro`/
  `planner`, same vocabulary as `api/log.ts`'s `VALID_TRANSPORT`), `crops` = station/route keyword
  fragments, `{crop}` = the substitution keyword (search results pass the destination station name).
  The marquee has no keyword context, so `{crop}` renders empty there — write offer copy that still
  reads correctly without it.
- **No hardcoded fallback list, deliberately.** Empty/failed API → the placement renders nothing.
  Restoring a fallback would keep showing offers that a partner disabled via `enabled = FALSE`
  (the spec's only supported takedown mechanism), so the DB must be seeded *before* deploy or the
  strip silently disappears. `db/affiliates.sql` seeds the 9 partners that used to be hardcoded.
- Files: `src/lib/affiliates.ts` (pure contract — validation, `{crop}`, §4.2/§4.3 sort ordering;
  imported by **both** the Function and the browser, so no Node/DOM globals),
  `api/affiliates.ts` + a mirrored dev middleware in `vite.config.ts` (keep in sync — same
  arrangement as `api/proxy.ts` vs `server.ts`), `api/affiliate-event.ts`,
  `src/lib/affiliateOffers.ts` (one shared fetch per tab session), `src/lib/affiliateTracking.ts`,
  and `src/components/AffiliateMarquee.tsx` (§4.3), shown under TRA/THSR results. The §4.2 content
  slot (「行程準備」 cards, `AffiliateSlot.tsx`) was removed at the owner's request (2026-11-09);
  the §4.2 ordering in `affiliates.ts` stays because the tests pin it.
- **Offers are cached 12 h at two layers, so a takedown is not instant.** `/api/affiliates` sends
  `s-maxage=43200` (each CDN node SELECTs about twice a day; every deploy purges it), and the browser
  keeps the list in `sessionStorage` (`src/lib/affiliateOfferCache.ts`, key `_rl_aff_v1`, 12 h cap) so
  reloads in the same tab never refetch. Only a 200 is cached (an empty list included) — caching a
  503/500 would hide offers for the whole session. Stored rows are re-run through
  `parseAffiliateOffers`, because storage is user-editable. Worst case an `enabled = FALSE` row stays
  visible ~24 h (CDN copy almost 12 h old + 12 h in an open tab); a redeploy clears the CDN half. The
  test pins the two TTLs equal.
- `npm run test:affiliates` pins the selection/validation rules, the session cache, **and** guards
  column drift between `db/affiliates.sql`, the Function and the dev middleware.
- Compliance is load-bearing, not cosmetic: outbound links need
  `rel="sponsored nofollow noopener noreferrer"`, every card needs its 贊助／合作推薦 label, and
  offer text is never injected as HTML (rows containing `<`/`>` are dropped).

## AI 乘車助理 (`/api/assistant`)

The 「問 AI」 button on the TRA/HSR, metro, 公車, 單車 and 規劃 tabs opens `src/components/RailAssistant.tsx` (lazy,
stays mounted once opened so the chat survives closing it; metro, 公車, 單車 and 規劃 each have their own instance,
so the chats stay apart). It answers **only from what the rider has on screen**, modelled on the sibling
RoamJellyWeb "Jelly" assistant:

- **Context, not a database.** On every question `App.tsx` rebuilds an `AssistantContext` from live
  state (`buildAssistantContext` in `src/lib/railAssistantClient.ts`): station names, date(s), each
  train's 車次／車種／dep／arr, the fare the list shows (`getPrice`), live delay (`liveBoard`, today's
  TRA only), THSR seats, the offline-snapshot time and the recent-search station names. Nothing else
  (no coordinates, no session id) is sent; the one exception is `context.nearby` (station names and
  distances only, see 「離我最近的站」 below). The server re-validates it (`sanitizeAssistantContext`).
- **Asking without a search (TRA/HSR only).** When a question names exactly two stations
  (「台北到台中下一班」, 「明天高鐵左營到台北」), `RailAssistant` looks the route up itself before
  sending: `src/lib/assistantRouteQuestion.ts` (pure, `npm run test:assistant-route`) finds the
  operator (高鐵／台鐵 words, else the current tab), the stations (臺 folded to 台, longest name wins,
  高鐵「高雄」= 左營, 「到 A 從 B」 swapped; three or one station → no guess) and the date (明天／後天／
  週五／下週五／12/20; not within the 14 pickable days, or unreadable → no lookup), and
  `src/lib/assistantRouteLookup.ts` reads the same static getters a search uses (`getTRATimetableOD` /
  `getTHSRTimetableOD` + the fare files) and builds the context with `search.lookedUp = true` (kept by
  the sanitizer for one-way only). Fares go through `src/lib/railFares.ts`, which App's `getPrice`
  uses too, so both show the same price. Looked-up trains have **no live delays or seats**; the prompt
  says so and never lets the model call them on time. Follow-ups (「那最後一班呢」「明天呢」「那到彰化呢」
  「從板橋呢」) reuse the last looked-up route until the on-screen search changes; a route equal to the
  on-screen search uses the screen data. Still one model call per question, no extra TDX call beyond
  what the getters already do. The 「帶入查詢」 button under such an answer calls App's
  `applyAssistantRoute`, which closes the panel and runs the recent-search fill→search flow.
  Metro, 公車, 單車 and 規劃 are unchanged: they still answer from the screen.
- **Rules first.** `answerLocally` answers short single-intent questions (下一班／首班／末班／最快／
  最便宜／幾班, incl. 回程) straight from the data, with no model call — this keeps working without a key.
- **Model second.** Anything else goes to OpenRouter **free** models via `src/lib/openrouterClient.ts`
  (ported from RoamJellyWeb, paid fallback removed) with the data in a delimited block and a scope
  rule: `rail` / `outside` / `unclear`. Outside and unclear never show model text — they get fixed
  copy (`assistantCopy`).
- **Topic check, not only the model's word** (`src/lib/assistantTopic.ts`). A jailbroken model can say
  `rail` and talk about anything; with no numbers the grounding guard sees nothing. So, before the
  model, `looksLikeJailbreak` refuses the question (and any history turn, since the browser sends the
  history) with the `outside` copy when it asks to ignore/forget the rules, role-play or take a new
  persona, reveal the system prompt, enter developer mode / DAN, answer without restrictions, or use
  base64/rot13 or a long encoded blob; it still counts as a question. After the model,
  `offTopicReason` turns a `rail` reply into the `outside` copy (`source: 'guard'`) when it holds code,
  HTML, prompt text or an encoded blob, or — beyond 16 characters — has no transit word at all (車、站、
  票、班、搭、轉乘、月台、捷運、公車、YouBike…, train/station/bus/ride…; 網站、線上、股票 don't count)
  and no station, stop, route or train name from the context. It is a word rule, not a classifier:
  a reply that slips in 「車」 or a station name still passes. Keep the false-friend list and the
  must-pass cases in the red-team test in step when adding words.
- **Grounding guard.** `findUngroundedFacts` rejects a reply that mentions any HH:MM, NT$ amount or
  車次 not in the context (delayed times and times the rider typed are allowed); the rider then sees
  the `guard` copy instead. Train cards under a reply are drawn from the context, never from model text.
  This is the "never show simulated data" rule applied to AI output — don't loosen it. The reply is
  normalised first (`src/lib/assistantNumbers.ts`): full-width digits, Chinese numerals before a unit
  (八點四十五分, 七點半, 三百五十元, 一百九十九次; the adverb 十分 stays), 12-hour clocks (8:45 pm,
  晚上 11:10 → 23:10; a bare 「3點10分」 may be 03:10 or 15:10; 24:25 = 00:25), and fares as 塊／台幣／
  NT／TWD／dollars; 車次 also as 「train #N」「列車 N」「自強 N」 (自強3000 is a type). On the TRA/HSR
  tabs a minute count next to 誤點／延誤／late must be a listed delay, and one next to 車程／全程／takes
  or written 「N 小時 M 分」 must be a listed ride time or a countdown to a listed time (±1).
- **After midnight.** Taipei 00:00–03:59 belongs to the previous service day (`legClock`): a search
  for today's date has not started yet (every train is still to come), a search for yesterday's date
  still has its 24~27 h trains (labelled 今晚). The rule answers and the cross-tab trim use it.
- **Which search the trains belong to.** App fills station names, date(s) and 單程／來回 from
  `lastSearchMetaRef` (the conditions the shown results were fetched with), never from the pickers,
  and sends no trains while a search is loading. A question is at most 50 characters (`MAX_MESSAGE_CHARS`;
  the input box stops there and grows to three lines at most), old user turns in `history` are cut
  to the same length, and context text drops `"` so a name cannot close the `"""` data block.
- **Gate + limits.** Same Gate ticket as the other live gateways (`denyUnlessLiveGatewayAllowed`),
  plus 8 questions／client／minute (`railAssistantHttp.ts`), 300-char questions, 8 history turns,
  15 s model budget (`vercel.json` gives the Function `maxDuration: 30`).
- **10 questions per device per Taipei day, without accounts** (`src/lib/assistantQuota.ts`). The
  device is a random id in a signed HttpOnly cookie `tr_ai_device` (HMAC with the gate secret,
  `Path=/api/assistant`, 1 year); the count lives server-side in `assistant_usage`
  (`db/assistant_usage.sql`, `DATABASE_URL`) via one upsert-if-under-limit, so editing the cookie
  cannot reset it and a forged id is ignored. A second, looser key — 60/day per hashed IP — only
  catches cookie clearing; it is loose because of carrier NAT, and a device question it refuses is
  given back. Every valid question counts, rule answers included; empty/over-long ones do not. The
  429 carries `error: 'daily_limit'` and fixed copy, before any model call; each 200 carries
  `quota: {limit, remaining}`, which the panel shows and uses to disable input at 0. No DB, a missing
  table or a 1.5 s timeout falls back to per-instance memory (fails open). This is a speed bump, not
  identity: a new browser, incognito or cleared cookies get a new device quota and a new network a
  new IP quota (each still needs a fresh proof-of-work ticket). Only login can make it one per person.
- **Metro tab** (`transport: 'metro'`, `src/lib/metroAssistant.ts`, pure). `MetroSearch` puts a
  reader in App's `metroAssistantSourceRef` (`assistantSource` prop, cleared on unmount); App calls it
  per question, so the context is whatever the metro tab shows right then and nothing is fetched for
  it: on 到站看板 the station, each line × direction (heading, platform, the next trains' minutes
  marked live／表定, today's first/last train, historical crowding level and hour); on 站到站 the
  stations, fares, ride time, legs, transfers (walk minutes), the scheduled departures (with each
  leg's times on a transfer trip), 依現場班次 and TDX headways for untimed lines, or "no route". Plus
  operator alert titles. Rule answers: 下一班／首班／末班 per direction on the board; 下一班／末班／
  票價／車程／幾班 on 站到站 (first train points to the board, fares/ride time on the board point to
  站到站). The guard adds a **minutes** check for metro (`findUngroundedMinutes`): every 「N 分」／
  「N min」 must be a board minute, ride／walk／wait minute, headway, or minutes-until a listed
  departure (±1, the clock moves between question and answer). No train cards on metro. The copy
  (`assistantCopy(lang, 'metro')`) talks about 捷運／輕軌 and 看板／站到站. The daily quota is shared
  with the rail tabs (one count per device). `npm run test:metro-assistant` pins it.
- **規劃 tab** (`transport: 'plan'`, `src/lib/planAssistant.ts`, pure; the RouteResult → data step is
  `src/lib/planAssistantBuild.ts`, browser only). `JourneyPlanner` puts a reader in App's
  `planAssistantSourceRef` the same way. The context is this search's routes (all tabs, each numbered
  as on screen: tab, travel minutes, start/end, transfers, total fare only when `routeTotalFare` has
  one, and every leg's kind／line／stops／times／minutes／leg fare), the tab open on screen, the
  search time and 最快／最省, or "no route". Rule answers on the open tab: 最快 (and a faster route on
  another tab), 最便宜 (only fully priced routes; says how many were left out, and that taxi／bike cost
  is not included), 什麼時候出發 (first ride leg of route 1, with the walk before it), 要多久, 票價,
  轉乘最少, 走多久. The guard uses the minutes check too, and also accepts differences between routes
  (「快 10 分鐘」「省 NT$20」), the minutes part of 「1 小時 15 分」, and 車次 found in a leg's line name.
  No train cards. `npm run test:plan-assistant` pins it.
- **公車 tab** (`transport: 'bus'`, `src/lib/busAssistant.ts`, pure). `BusSearch` puts a reader in
  App's `busAssistantSourceRef` the same way; it reads the page on screen and fetches nothing: a stop
  page (each side's heading, every route × direction with its 往 terminus and ETA), a route page (the
  direction shown — `RoutePage` writes it to `dirRef` — every stop's ETA, the stop the rider came
  from, the other direction's terminus only), the 常用 list, or the nearby stops (names, metres,
  route names; no ETAs). ETAs are the screen's: whole minutes, 進站中, 表定 HH:MM only from
  `NextBusTime`, the three status texts, otherwise 無資料, plus the reading time and whether it is
  stale (`'expired'` = cleared after 5 min, `'error'` = last refresh failed). Rule answers: N 還要多久
  (route name matched from the screen, digits never run into digits: 「30」 is not 「307」), 哪班最快來,
  這站有哪些公車, 還有車嗎 (only 末班車已過／今日未營運 count; there are no last-bus times), and on a
  route page 「X 還要多久」 for a named or the focus stop. **There is no bus fare in the data**, so a
  fare question gets fixed copy with no number and the guard blocks every amount; minutes (±1) and
  HH:MM must come from the screen too, so 「每 10 分鐘一班」 is blocked. The launcher hides while the
  route keypad is open (`onKeypadOpenChange`), because the keypad sits under it. No train cards.
  `npm run test:bus-assistant` pins it.
- **單車 tab** (`transport: 'bike'`, `src/lib/bikeAssistant.ts`, pure). `BikeSearch` puts a reader in
  App's `bikeAssistantSourceRef` the same way: the docks on screen (nearby or search results, up to
  20, nearest first, plus the opened dock), 借車／還車 mode, each dock's bikes, e-bikes, empty docks,
  metres and 暫停營運, the reading time, 'stale' / 'loading', the Taipei backup feed flag and the 常用站.
  Counts older than 10 minutes are cleared (`state: 'expired'`), never sent as current. Rule answers:
  哪裡借得到車, 哪裡可以還車, 有電輔車嗎 (the 3 nearest open docks with one), 「X 還有幾台」 (named or
  opened dock). **There is no YouBike pricing in the data**, so a fare question gets fixed copy with no
  number and every amount is blocked. The guard also checks **counts** (「N 台／輛／空位」), **metres**
  (±max(10 m, 5 %)), **km** (±0.1) and walking minutes (75 m a minute, as on screen). No train cards.
  `npm run test:bike-assistant` pins it, together with the cross-tab rules below.
- **Any tab can answer about the others** (`src/lib/assistantViews.ts`, browser only). The latest view
  of each tab is kept in **sessionStorage** (`_rl_ai_views_v1`): only in this browser tab, gone when it
  closes, never localStorage and never stored server-side. A view is saved when the rider leaves a tab
  (`switchMainTab`, before the tab's component unmounts), on `pagehide`, and on every question; a
  screen with nothing to answer from is not saved, so it never overwrites a useful one. Each question
  sends `context.others` (up to 5 tabs, newest first, ≤ 12 h old, ≈36 000 characters in total). The
  server re-validates them (no nested `others`, no recent searches), computes each age, and **clears
  live readings that are too old**: metro board minutes after 2 min, bus ETAs after 5, bike counts
  after 10, TRA delays and THSR seats after 10; another tab's rail trains are cut to 40 from 30 min ago
  (today). The system prompt gets a cross-tab section before the grounding rules: every tab is in
  scope everywhere, and each other-tab block is labelled with its tab, read time and age. A short
  question that names one other tab (`mentionedTab`: 「捷運」「YouBike」…; 單車接駁 is a 規劃 category and
  does not count, and the 規劃 tab never diverts) is answered by that tab's rules from its saved view,
  prefixed 「（你 HH:MM 在X分頁查到的）」, with no train cards; with no saved view it goes to the model,
  which says so. The guard grounds against the union of this tab and the other tabs' data plus their
  read times and ages; on TRA/HSR tabs 「N 分」 is checked only when the question names a non-rail tab.
  **The daily quota is still 10 per device across every tab** (`assistantQuota.ts` keys on the
  device, not the tab), and rule answers count too.
- **「離我最近的站」「我在哪」, and weather** (`src/lib/assistantLocation.ts`, pure; browser side
  `src/lib/assistantNearby.ts`; `npm run test:assistant-location`). `detectLocationIntent` spots a
  nearest-station question (離我最近／附近／nearest + 站 or a kind word: 台鐵、高鐵、捷運／輕軌、公車、
  YouBike; no kind → the current tab's kind, 規劃 → TRA+THSR+metro) and 我在哪. Timetable questions
  (最近一班), a named place (台北車站附近…), food/hotels and riding-in-weather (颱風天高鐵會停駛嗎) are
  not location questions. The app's "never prompt on its own" rule holds: the chat first posts its own
  question with 「使用我目前的位置」／「不用了」, and the browser prompt appears only from that tap
  (`'granted'` permission locates straight away; `'denied'` or no geolocation answers at once). The fix
  is taken with `navigator.geolocation` directly (`maximumAge` 0) — **not** `requestGeolocation`,
  which would put it in `_currentGeo` and so into query logs — and is never saved (`saveLocation`,
  localStorage, `assistantViews` all untouched); the component keeps it in memory 2 min to answer
  another kind, the result 9 min. The nearest of each kind is computed in the browser from the static
  station files (TRA without 臺北-環島, THSR, all 7 metro systems merged by name with their line
  names, the bus 站位 file of the region; YouBike through `/api/youbike`, which gets the coordinates
  but the model never does), within `NEARBY_MAX_M` (30 / 80 / 10 / 2 / 1.5 km). Only names, line names
  and distances rounded to 10 m go to the server as `context.nearby` (≤ 10 min old, re-validated,
  never nested in `others`); `answerLocally` answers from it before any tab rule (「最近的捷運站」 is
  not a board question), so it costs one of the 10 questions; a follow-up goes to the model with a
  「Nearby」 block and the guard grounds metres, km, walking minutes (m/75) and dock counts against it.
  Denied, unsupported, timed out, declined and weather are fixed copy in the browser: no server call,
  no quota. Far from everything says 「N 公里內沒有…」, unreadable data says so, accuracy > 500 m adds a
  warning, and 我在哪 names the nearest stations only — never an address. When the tab (or another
  tab's saved view) already lists nearby YouBike docks or bus stops and only that kind is asked
  (`nearbyAnsweredByTabs`), the tab answers as before. **Weather is out of scope**: no data source.
- Files: `src/lib/railAssistant.ts` (pure, shared by Function and tests), `railAssistantHttp.ts`
  (handler), `api/assistant.ts` (Vercel) and the mirrored `/api/assistant` route in `server.ts` —
  keep the two in sync. UI strings live in the component's lazily registered `assistant` i18n
  namespace; only the launcher label is in `src/i18n.ts`. `npm run test:rail-assistant` pins the
  boundary, guard, gate, rate limit and daily quota; `npm run test:assistant-redteam` pins the
  adversarial cases (other number formats, after midnight, forged history, junk bodies, model
  errors, quota bypass and races, stale other-tab data, jailbreaks and off-topic replies, and
  questions and answers that must not be withheld);
  `npm run test:db-schema` pins `assistant_usage` against its INSERT.

## Environment variables (`.env.example`)

- `TDX_CLIENT_ID` / `TDX_CLIENT_SECRET` — required for the server-side proxy and `fetch-data`.
  These replaced the old client-side `VITE_TDX_*` vars (now deprecated; do not reintroduce
  client-exposed TDX keys).
- `DATABASE_URL` — Neon Postgres for query logging, feedback and affiliate `Rail_Audit_log` events
  (optional; app works without it).
- `OPENROUTER_API_KEY` — OpenRouter key for the AI 乘車助理 (free models only). Server-only, never
  `VITE_*`. Optional: without it the assistant still answers the rule-based questions.
- `SUP_DATABASE_URL` / `AFFILIATE_PROJECT_NAME` — the shared affiliate DB and this project's
  partition name; see the affiliate section above. Server-only, never `VITE_*`.
- `APP_URL` / `VITE_APP_URL` — canonical site URL used for sitemaps, hreflang and self-links;
  `server.ts` and the SEO scripts substitute it for the hardcoded `taiwanrail.vercel.app`.
- `npm run icons:render` regenerates every site icon — `public/logo.svg` (favicon + AppDrawer
  badge), `public/pwa-*.png`, `public/apple-touch-icon.png` (+ an identical
  `apple-touch-icon-precomposed.png`) and `public/favicon.ico` (PNG-in-ICO 16/32/48; browsers ask
  for both names unprompted, and without a file the SPA rewrite answered with `index.html`) — from the master artwork
  `brand/icon-source.jpeg` via Puppeteer (needs a Chrome; set `PUPPETEER_EXECUTABLE_PATH` to the
  system Chrome if Puppeteer's own isn't installed). To change the logo, replace the master and
  re-render; **never rename the outputs** — index.html, the manifest, the generated SEO pages and
  `AppDrawer` all reference those names. The script crops the master's wide margin (`CROP`) and
  gives `pwa-192/512` and `logo.svg` transparent rounded corners; the maskable PNG and
  `apple-touch-icon.png` stay opaque squares because Android/iOS apply their own mask (iOS paints
  transparency black). The art is raster, so `logo.svg` is a thin SVG wrapping a
  small embedded JPEG (hence no `mask-icon`: Safari needs a single-colour vector there). The
  committed icons were once corrupt (a JPEG round-tripped through a UTF-8 decode, saved under a
  `.png` name), which silently broke the install icon and every `og:image`/`twitter:image`
  preview. `vercel.json` gives these fixed-name icons, the manifest and everything under `/data/`
  `Cache-Control: public, max-age=86400` (Vercel's default made every page view revalidate them —
  `/logo.svg` counted as many requests as `/`). So a replaced icon or data file can reach a
  returning browser up to a day late; a data **format** change needs a new file name. HTML and
  `/api/` stay uncached by that rule (`npm run test:request-savings`). Never hand-edit those binaries — re-render them. The manifest ships `any` and
  `maskable` as **separate** files: the master's Taiwan outline touches Android's 80% safe circle,
  so the maskable PNG scales the art down and pads it with the master's background colour.
- `GEMINI_API_KEY` and `@google/genai` (Google AI Studio scaffolding, never used by a feature)
  were removed, along with the `vite.config.ts` `define` that mapped the key into client code.
  Never put a secret in Vite `define` or a `VITE_*` var: anything client code reads that way is
  shipped in the public bundle. AI calls go through a server-only key in an `api/` Function.
