# We Are All Jacky

An anonymous, one-button show of support for Jacky Jie Cai Liang (梁杰财): justice for Jacky, and #StopAsianHate. Press **YES** and the count updates live.

Live at [wearealljacky.com](https://wearealljacky.com).

## Stack

- **Astro** (static build) for the page, with self-hosted fonts and inlined CSS. The UI is translated into 26 languages (picked from the browser, switchable for the current page view; nothing is saved). The headline flashes through every language on load, then cycles "We are all" through them, and the rest of the page copy switches with it. Picking a language from the list stops the cycling for that page view; a refresh starts over with the sweep. The fine print stays in English.
- **Cloudflare Workers** with Static Assets: the Worker only runs for `/api/*`; everything else is served straight from the asset store.
- **D1** as the source of truth (`votes`, plus a single trigger-maintained `total` row, so reading the count is one row).
- **Durable Object** (`Tally`, one global instance) holds the total in memory and pushes it to every open page over hibernatable WebSockets. Broadcasts are coalesced to at most ~4 per second.

## How a vote is counted

- Each browser gets a random ID in an HttpOnly cookie. One row per ID, so repeat presses do nothing.
- To slow down scripted voting, each network address may add at most 20 yeses (generous for shared office or mobile networks). The address is never stored: only `HMAC-SHA256(IP_SALT, address)`, truncated, is kept. IPv6 addresses are reduced to their /64 first.
- The country comes from Cloudflare's `request.cf.country`; unknown and Tor become `ZZ`.
- Writes check the `Origin` header.
- "Withdraw my yes" (`DELETE /api/vote`) deletes the row, lets the trigger lower the count, and clears both cookies.
- Workers invocation logs are off (`wrangler.jsonc`), so no per-request logs with network addresses are kept; only errors are logged.

## Caching

| Path | Policy |
| --- | --- |
| `/_astro/*` | `immutable`, 1 year |
| `/` | 60 s, stale-while-revalidate 10 min |
| `/api/stats` | edge cache 5 s, stale-while-revalidate 30 s |
| `/api/live` | WebSocket, live updates |

## Develop

```bash
npm install
npm run db:migrate:local
npm run dev            # astro build + wrangler dev on :8791
```

Local secrets go in `.dev.vars` (not committed):

```
IP_SALT=any-local-value
```

## Deploy

```bash
npx wrangler secret put IP_SALT     # a long random string; never change it after launch
npm run db:migrate:remote
npm run deploy
```

`npm run og` regenerates `public/og.png` from `scripts/og.html` with headless Chrome.

## Disclaimer

An independent, unofficial project. Not affiliated with or endorsed by Jacky or any person, company or organization. See the fine print on the page.
