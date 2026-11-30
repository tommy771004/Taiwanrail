# Honeypot paths and proof of work before a gate ticket

## Decision

**Scanners** (requests for `.env`, `*.php`, `wp-admin`, `.git/`, `phpmyadmin` …) used to get
`index.html` with 200 from the SPA catch-all. They now go to `/api/trap` (rewrite source
`TRAP_REWRITE_SOURCE` in `src/lib/honeypot.ts`, placed before the catch-all in `vercel.json`,
mirrored by `server.ts`):

- **secrets** (`.env`, `.git/config`, `.aws/credentials`, `wp-config.php`) answer a believable
  fake `.env`. `HONEYPOT_ENV_FILE` replaces it with a canarytokens.org AWS key pair, so whoever
  tries the key sends an alert with their address.
- **bait** — `/admin-backup/`, mentioned only by `robots.txt` (Disallow, every crawler group) and
  a hidden `rel="nofollow"` link in `index.html`'s `<noscript>`. Crawlers that honour robots.txt
  never fetch it; scanners that read robots.txt for juicy paths do. It is a fake directory
  listing whose files are all bombs.
- **bomb** — everything else. The first hit from an address in 24 h, if it accepts gzip, gets
  ~1 MB that inflates to 1 GiB (1024 gzip members of 1 MiB of zeros). Later hits get a tiny 404,
  so a scan of hundreds of paths costs about 1 MB of transfer.

Every hit is a row in `honeypot_hits` (`db/honeypot_hits.sql`, `DATABASE_URL`). `/api/gate`
refuses a ticket to an address with a hit in the last 24 h (`403 Forbidden`, no reload code):
**live data only**. Pages, timetables and `/data/*` stay open, because a mobile carrier's
shared address can hold a scanner and many riders. A failed or slow lookup (1.5 s) lets the
request through.

**Live-gateway abusers**: `/api/gate` mints only for a solved proof of work. A challenge is
stateless and HMAC-signed with `GATE_SECRET` (expiry 15 min, difficulty, random part, hash of the
client address), and a solution is spent once per instance. The SPA solves it with a plain
SHA-256 loop (`src/lib/powSolver.ts`, yields every 8k tries): 16 leading zero bits (~65k hashes,
a fraction of a second on a phone), 20 bits for an address that used 5+ mint slots in the last
minute. Each ticket comes with the next challenge, so the silent renewal costs no extra round
trip; a page load costs one (challenge, then mint).

A missing or wrong solution answers `403 {code: 'reload_required', pow}`. The current client
reads `pow` first and retries once; bundles from 2026-11-05 on reload into one that solves it;
older bundles already stop at the 6-hour chain limit.

## Why

The catch-all made every scanner probe a 200, and nothing recorded who was scanning. A path no
rider ever requests is the only signal with no false positives, so deception, logging and the
ban all hang off it, never off traffic shape. **Never serve fabricated transit data**, even to a
suspected abuser: a misjudged rider, or a scraper that republishes it, puts a false timetable in
front of a real person.

Proof of work does not stop a determined native client (65k hashes is milliseconds in Go). It
stops replaying the mint request, which is what cheap abuse does, makes mass minting pay CPU,
and leaves riders untouched. Rate limits at the edge stay with Vercel Firewall
(`docs/vercel-firewall-rate-limit-guide.md`).

## Considered options

- **Tarpit (drip the response slowly)**: rejected. On Vercel the Function's duration is our bill.
- **Fake timetables for forged tickets**: rejected, see "never serve fabricated transit data".
- **Ban the whole site for a flagged address**: rejected because of carrier-grade NAT. Live data only.
- **Auto-add flagged addresses to the Vercel Firewall IP block list via API**: deferred. It needs a
  Vercel token in the Function and has plan limits; the gate ban covers the paid part (TDX quota).
- **Captcha**: still rejected (ADR-0005).

## Consequences

- `db/honeypot_hits.sql` must be applied, or bans only hold per instance (still safe, quieter).
- Bandwidth: about 1 MB per new scanner address per day.
- `HONEYPOT_ENV_FILE` is optional; without it the built-in fake is served.
- Every live page load sends one extra request to `/api/gate`.
