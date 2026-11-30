# Vercel Firewall rate limits for the live gateways

Updated 2026-11-30. Companion to ADR-0005/0006. The in-app limits are per serverless
instance, best-effort. These rules are global and stop traffic
**before** a Function runs or a CDN request is billed.

Hobby allows 3 custom rules per project and one is already `Deny retired pageview endpoint`
(`docs/vercel-firewall-pageview-guide.md`). The two rules below use the remaining two. Check the
current rate-limit allowance for your plan in the dashboard before publishing.

The window and request counts are deliberately not written here (this repo is public):
keep them in the dashboard only. Choose them from the Firewall traffic view: well above what
one rider sends in a minute — the WAF counts CDN hits too, and a carrier's shared address
carries many riders — and well below what the abuse you saw sends.

## Rule 1: `/api/tdx/`

Project → **Firewall** → **Configure** → **+ New Rule**

- Name: `Rate limit TDX proxy`
- If **Request Path** · **Starts with** · `/api/tdx/`
- Then **Rate Limit**: Fixed window, key **IP Address**, action **Too Many Requests (429)**

A 429 makes `fetchTDXApi` fall back to its cache or nothing, never to invented data.

## Rule 2: `/api/gate`

- Name: `Rate limit gate mint`
- If **Request Path** · **Equals** · `/api/gate`
- Then **Rate Limit**: Fixed window, key **IP Address**, **429**

A page load is two gate requests (challenge + mint) and each silent renewal one, so this limit
can be much lower than rule 1's.

## Order

`Deny retired pageview endpoint` first, then these two. Do **not** add a rule for the honeypot
paths: `/api/trap` has to run to record the address and serve the fake.

## Verify

Send more requests than the limit in one window to a `/api/tdx/` URL with `curl` in a loop and
count the status codes: 403 (no ticket) until the limit, then 429. Firewall → Traffic, filtered
by rule, shows the hits. To undo, disable the rule and Publish; no redeploy is needed.

## Honeypot checks after deploy

```bash
curl -i https://taiwanrail.vercel.app/.env                                    # 200, fake .env
curl -s --compressed https://taiwanrail.vercel.app/wp-login.php | wc -c          # do NOT run: inflates 1 GiB
curl -sI -H 'Accept-Encoding: gzip' https://taiwanrail.vercel.app/wp-login.php   # 200 + Content-Encoding: gzip (first time)
```

Then in Neon: `SELECT * FROM honeypot_hits ORDER BY created_at DESC LIMIT 5;`. Your own address is
now banned from live data for 24 h: `DELETE FROM honeypot_hits WHERE ip = '<your ip>';` and wait up
to 24 h for instances that cached it, or test from another network.
