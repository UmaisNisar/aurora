# Aurora: PWA platform constraints and the $0 hosting stack

Research date: 2026-11-29. Scope covers PWA behaviour on iOS and Android and the $0 hosting, scheduling, storage and push stack. Space-weather, weather, maps and routing data are out of scope.

**Legend**
- **Verified** means read on a primary source (WebKit blog, Apple docs, MDN browser-compat-data, or the provider's own pricing or limits page) during this session.
- **UNVERIFIED** means the claim comes from a secondary source, general knowledge, or a page that did not load fully.
- Provider limits change often. Every figure below is as read on 2026-11-29.

> **Version note.** The brief asked for iOS 26.x behaviour, but iOS 26 is no longer the newest release. Apple's Safari 27.0 release notes are dated 2026-09-14, and search results show Safari 27.1 notes dated 2026-10-23. I found **no Home Screen web app, push, manifest, badging or wake-lock entries** in the Safari 27.0 notes, and the WWDC26 WebKit post doesn't mention them either. I read only the first ~100k of ~117k characters of the 27.0 notes, so a late entry could have been missed. The iOS 26 changes below still apply.
> Sources: [Safari 27 release notes](https://developer.apple.com/documentation/safari-release-notes/safari-27-release-notes.md), [WWDC26 WebKit post](https://webkit.org/blog/17967/news-from-wwdc26-webkit-in-safari-27-beta/)

---

## 1. Capability table (iOS Home Screen web app vs Android Chrome)

| Capability | iOS / iPadOS (installed to Home Screen) | Min iOS | Android Chrome | Source | Status |
|---|---|---|---|---|---|
| Web Push | Yes, **only for Home Screen web apps**. Not available in a Safari tab on iOS. | 16.4 | Yes, in a browser tab too, no install needed | [WebKit: Web Push for Web Apps](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/), [Apple: Sending web push](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers) | Verified (iOS). Android from general knowledge. |
| Permission prompt needs a user gesture | Yes. Apple: "call the push subscription method immediately from the gesture's event handler." | 16.4 | Chrome also gates prompts. Its rules are quieter, not identical. | Apple doc above | Verified (iOS) |
| Silent / invisible push | **Not allowed.** "If you don't, Safari revokes the push notification permission for your site." `userVisibleOnly: true` is required. | 16.4 | Chrome also requires `userVisibleOnly: true` | Apple doc above, [Meet Declarative Web Push](https://webkit.org/blog/16535/meet-declarative-web-push/) | Verified (iOS) |
| Declarative Web Push (no service worker needed; JSON with `"web_push": 8030`, `notification.title`, `navigate`, optional `app_badge`) | Yes, Home Screen web apps | 18.4 | Not shipped as far as I know | [WebKit: Safari 18.4](https://webkit.org/blog/16574/webkit-features-in-safari-18-4/), [Meet Declarative Web Push](https://webkit.org/blog/16535/meet-declarative-web-push/) | Verified (iOS). Android UNVERIFIED. |
| Badging API (`navigator.setAppBadge`) | Yes, Home Screen web apps. Works even before notification permission. `0` clears the badge. | 16.4 | **No** (BCD `chrome_android: false`) | [MDN BCD Navigator.json](https://github.com/mdn/browser-compat-data/blob/main/api/Navigator.json), WebKit 16.4 post | Verified |
| Background Sync (`SyncManager`) | **No** (`safari: false`, webkit.org/b/182565) | n/a | Yes (Chrome 49) | [BCD SyncManager.json](https://github.com/mdn/browser-compat-data/blob/main/api/SyncManager.json) | Verified |
| Periodic Background Sync | **No** | n/a | Chrome 80. Only for **installed** apps with engagement score > 0. The browser sets the frequency. Only fires on networks the device has used before. | [BCD PeriodicSyncManager.json](https://github.com/mdn/browser-compat-data/blob/main/api/PeriodicSyncManager.json), [Chrome docs](https://developer.chrome.com/docs/capabilities/periodic-background-sync) | Verified |
| Service-worker lifetime in a `push` event | No documented time budget found. Field reports show cold workers and `getSubscription()` returning null inside push handlers. | n/a | Chrome kills long-running workers; no exact figure checked | WebKit bugs [268797](https://bugs.webkit.org/show_bug.cgi?id=268797), [252544](https://bugs.webkit.org/show_bug.cgi?id=252544) | **UNVERIFIED.** Design for "show the notification immediately, no other work". |
| Storage quota | Home Screen app gets "the same origin quota and overall quota as when it is opened in a browser app": up to 15% of disk per origin for non-browser apps, 60% in the Safari browser app. `persist()` is granted by heuristics "like whether the website is opened as a Home Screen Web App". | 17.0 | Chromium quota model | [WebKit: Updates to Storage Policy](https://webkit.org/blog/14403/updates-to-storage-policy/) | Verified |
| 7-day script-writable storage deletion (ITP) | Applies to Safari browsing: storage is deleted after 7 days of Safari use without interaction. Home Screen web apps "have their own counter of days of use", reset by actual use. WebKit says "We do not expect" data deletion there. WebKit bug [232302](https://bugs.webkit.org/show_bug.cgi?id=232302) (closed WONTFIX) suggests `display: minimal-ui` is treated like the browser. **Use `standalone`.** | 13.4+ | Not applicable (Chrome has no 7-day rule) | [WebKit: Full Third-Party Cookie Blocking](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/) | Verified (2020 wording; re-checked nothing newer) |
| Home Screen = web app by default | Every site added to the Home Screen opens as a web app. "Open as Web App" is on by default. **A manifest is no longer required**, but manifest icons are used if present. | 26.0 | Install via `beforeinstallprompt` or menu | [WebKit: Safari 26.0](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) | Verified |
| Install prompt API (`beforeinstallprompt`) | No. The user must use Share → Add to Home Screen. | n/a | Yes | General knowledge | UNVERIFIED this session |
| Geolocation | Supported (`safari_ios ≤3`), foreground only. No background location for web apps, and Geolocation isn't exposed to service workers. | old | Supported | BCD Navigator.json | Verified that it's supported. Standalone permission persistence is **UNVERIFIED**. |
| Vibration API | **No** (`safari_ios: false`) | n/a | Chrome 32. Needs a user gesture since Chrome 60. | BCD Navigator.json | Verified |
| Haptics workaround: `<input type="checkbox" switch>` | Clicking the label of a switch checkbox fires a system haptic (iOS 18 added the haptic). The `ios-haptics` package README says Apple **patched it in iOS 26.5**, and a WebKit bug asks to require user activation. **Don't depend on it.** | 18 (switch control from 17.4) | Use `navigator.vibrate` | [WebKit switch post](https://webkit.org/blog/15054/an-html-switch-control/), [ios-haptics README](https://unpkg.com/ios-haptics@3.1.1/README.md) | **UNVERIFIED** (patch claim from a single source) |
| Screen Wake Lock (expedition mode) | Works in Home Screen web apps from 18.4. On 16.4–18.3 it was partial and "does not work in standalone Home Screen Web Apps". | **18.4** | Chrome 84 | [BCD WakeLock.json](https://github.com/mdn/browser-compat-data/blob/main/api/WakeLock.json), Safari 18.4 post | Verified |
| Safe areas | `<meta name="viewport" content="..., viewport-fit=cover">` plus `env(safe-area-inset-top/right/bottom/left)`. `constant()` was removed. | 11 | Chrome supports `env()` safe areas | [WebKit: Designing for iPhone X](https://webkit.org/blog/7929/designing-websites-for-iphone-x/) | Verified (2017 post) |
| Status bar | `<meta name="apple-mobile-web-app-status-bar-style">` only applies in standalone mode. Apple's archived doc shows `black` and describes "translucent black" for full screen. The value names `default` / `black` / `black-translucent` come from general knowledge. `theme-color` is standard. | old | `theme-color` | [Apple archive: Configuring Web Applications](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/ConfiguringWebApplications/ConfiguringWebApplications.html), [MDN meta name](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name) | Partly UNVERIFIED (archived 2016 doc) |
| Splash screen | `<link rel="apple-touch-startup-image" href=...>`. Without it, iOS shows a screenshot of the last launch. iOS needs per-device sizes and does not build a splash from the manifest. | old | Built from the manifest (`name`, `background_color`, icon) | Apple archive doc | Partly UNVERIFIED (2016 doc; no current Apple page found) |
| Device motion / orientation | Now HTTPS-only (secure context) | 26.4 | HTTPS | [WebKit: Safari 26.4](https://webkit.org/?p=17862) | Verified |

### What this means for Aurora on iPhone

1. **Push only works after the user installs the app.** The UI must detect `matchMedia('(display-mode: standalone)')` (or `navigator.standalone`) and show an "Add to Home Screen" guide before it offers alerts.
2. **The phone can't check the forecast in the background.** iOS has no Background Sync or Periodic Sync, so every "conditions met" decision must happen on the server and arrive by push.
3. **Every push must show a notification.** Never send "data-only" refresh pushes on iOS.
4. **Expedition mode** can use Screen Wake Lock (iOS 18.4+) and foreground Geolocation. There is no vibration, so use visual and audio cues; the haptic hack is unreliable.
5. Set `"display": "standalone"` in the manifest (not `minimal-ui`) to get the Home Screen storage counter and treatment.

---

## 2. Push design

### 2.1 Library and protocol facts

- **`web-push` npm package.** v4.0.0, licence **MPL-2.0**, `engines: node >= 16`. Dependencies: `jws`, `asn1.js`, `http_ece`, `https-proxy-agent` ([npm registry](https://registry.npmjs.org/web-push/latest)). It supports VAPID, `aes128gcm`, TTL, Urgency and Topic ([README](https://github.com/web-push-libs/web-push)).
  - MPL-2.0 is file-level copyleft: using it unmodified as a dependency puts no obligation on Aurora's own code.
  - It uses Node `crypto` and `https`. Cloudflare lists both as supported under `nodejs_compat` ([Workers Node.js APIs](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)), but **whether `crypto.createECDH` and the full `web-push` send path run on Workers is UNVERIFIED.** WebCrypto-plus-fetch alternatives exist (for example `web-push-neo`, `@pushforge/builder`), but I haven't checked their maintenance.
- **Payload size.** Apple returns `413 PayloadTooLarge` above **4 KB**. RFC 8291 gives **3,993 octets** of plaintext at most. Keep payloads under ~1 KB. ([Apple](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers), [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291))
- **Apple's requirements** (all verified on the Apple doc above):
  - VAPID JWT `sub` must be a URL or `mailto:`. `aud` must be the push service origin. `exp` must be no more than 1 day ahead.
  - "Don't refresh your JWT more frequently than once per hour." Cache one JWT per push-service origin for about 12 h.
  - `TTL` is required. A missing or non-positive value gives `BadTtl`. APNs stores undelivered pushes for up to 30 days, depending on TTL.
  - `Urgency` is one of `very-low | low | normal | high`. Use `high` to deliver immediately.
  - `Topic` is ≤32 base64url characters and coalesces pending pushes.
  - `410` means the subscription has expired: delete it. `429 TooManyRequests` comes from too many consecutive pushes to one device.
  - Allow outbound access to `https://*.push.apple.com`. TLS with SNI is required.
  - No Apple Developer Program membership is needed.

### 2.2 Accounts: none. Store the subscription under a random device id.

- On first opt-in, the client generates `deviceId = crypto.randomUUID()`. The server returns a random `deviceSecret`, and the client keeps both in IndexedDB.
  - The server stores only `sha256(deviceSecret)`.
  - Every preferences or subscription call sends `Authorization: Bearer <deviceId>.<deviceSecret>`. The server checks the hash and denies by default.
  - This follows the global security rule that every action changing user data checks who is asking.
- Suggested tables (names illustrative):
  - `devices(id, secret_hash, created_at, last_seen_at, tz, platform)`
  - `push_subscriptions(device_id, endpoint UNIQUE, p256dh, auth, vapid_key_id, created_at, last_ok_at, fail_count)`
  - `preferences(device_id, max_drive_minutes, min_visibility_pct, min_window_minutes, home_cell, quiet_hours, alert_levels)`
  - `alerts_sent(device_id, dedupe_key, level, sent_at, UNIQUE(device_id, dedupe_key, level))`
- **Privacy:**
  - Store "home" as a coarse cell (for example ~0.1° rounding or a geohash with 5 characters), not exact coordinates.
  - Never log `endpoint`, `p256dh` or `auth`. Log the device id only.
  - The push endpoint URL is itself a capability, so treat it like a secret.
- **Validation:**
  - Accept endpoints only on known push-service hosts (`*.push.apple.com`, `fcm.googleapis.com`, `updates.push.services.mozilla.com`, Windows `*.notify.windows.com`). This stops the server being used to POST to arbitrary URLs (SSRF).
  - Cap the body size.
  - Schema-validate the preferences.
- **Lifecycle:**
  - On every app open, call `pushManager.getSubscription()` and re-POST it if the endpoint changed.
  - Delete the subscription on `404` or `410`.
  - Delete devices that have been unseen for N months.
  - Support for `pushsubscriptionchange` on Safari is **UNVERIFIED**, so don't rely on it.
- **Losing the device id.** If the user deletes and reinstalls the Home Screen app, the device id is gone and the old subscription eventually returns 410. Offer an optional "export settings code" to restore preferences. A real account isn't needed.

### 2.3 Message format

Send a payload that works both declaratively (iOS 18.4+) and imperatively (service worker on everything else):

```json
{ "web_push": 8030,
  "notification": { "title": "Aurora: GO in 40 min - Lake X (2h10 drive)",
                    "body": "87% visibility, 95-min window from 22:40",
                    "navigate": "https://<app>/o/<opportunityId>",
                    "app_badge": 1, "tag": "lakex-2026-11-29" },
  "aurora": { "v": 1, "opp": "<opportunityId>", "level": "go" } }
```

- On iOS 18.4+ the browser displays this even if the service worker fails. Older clients and Android handle it in the service worker's `push` handler, which must call `showNotification` immediately (no fetches first).
- Headers to send:
  - `TTL`: time until the viewing window ends, capped at e.g. 6 h. A stale aurora alert is worse than none.
  - `Urgency: high` for "go now" and `normal` for "tonight looks promising".
  - `Topic: <dest>-<yyyymmdd>`, so an undelivered older alert is replaced by the newer one.

### 2.4 Avoiding spam

1. **Dedupe key** = `(device, destination, local-night date, level)` with a unique constraint in `alerts_sent`. An insert conflict means "already sent".
2. **Levels and hysteresis.** Only *upgrades* re-alert ("possible" → "likely" → "go now"). Trigger at ≥85% and re-arm only after the forecast falls below e.g. 75%, so it doesn't flap around the threshold.
3. **Persistence.** Require the condition on two consecutive evaluations (e.g. 2 × 5 min), unless it's a "go now" with a short window.
4. **Cool-downs and caps.** At most one alert per destination per night per level, and a per-device cap of e.g. 3 per night. Collapse several destinations into one "3 spots meet your criteria" notification.
5. **Quiet hours** set by the user, but let "go now" through if the user opts in. Aurora alerts are inherently at night.
6. **No "all clear" pushes.** Show cancellations in the app or badge instead.
7. **Server-side rate limit** per device for the subscribe and preferences endpoints. Respect `429` from push services with back-off.

---

## 3. Hosting at $0: comparison

| Platform | $0 terms (verified 2026-11-29) | Scheduling on $0 | Compute limits on $0 | Verdict for Aurora |
|---|---|---|---|---|
| **Vercel Hobby** | "Personal, non-commercial use" (fair-use guidelines and ToS §4, per search excerpts). Monthly: 1M function invocations, **4 active-CPU hours**, 100 GB transfer. If you exceed them, you usually wait **30 days**. | Legacy **Cron Jobs: once per day**, ±59 min ([docs](https://vercel.com/docs/cron-jobs/usage-and-pricing)). New **Schedules (beta)**: every **15 min** at most, always a **15-min jitter window**, **5,000 runs per billing period**, 500 dynamic schedules ([limits](https://vercel.com/docs/schedules/limits)). | Function max **300 s** ([Hobby](https://vercel.com/docs/plans/hobby)) | Good front-end host. Weak as the alert engine: a 15-min cadence with up to 15 min of jitter, plus a beta product. The non-commercial clause binds if Aurora ever earns money. |
| **Cloudflare Workers Free** | **100,000 requests/day.** Static-asset requests are "free and unlimited" ([doc](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)). | **Cron Triggers: 5 per account**, minute granularity, UTC. Changes take up to 15 min to propagate. No delivery guarantee stated ([doc](https://developers.cloudflare.com/workers/configuration/cron-triggers/)). | **10 ms CPU per invocation (HTTP and cron)**. Cron wall time up to 15 min. 128 MB memory. **50 subrequests** ([limits](https://developers.cloudflare.com/workers/platform/limits/)). | Best scheduler at $0: true 1–5 min cadence. **10 ms CPU is the limit that binds first.** |
| ↳ D1 (Free) | **500 MB per DB, 10 DBs, 5 GB per account. 5M rows read/day, 100k rows written/day.** Queries fail until 00:00 UTC once a limit is exceeded. Each index adds a written row ([limits](https://developers.cloudflare.com/d1/platform/limits/), [pricing](https://developers.cloudflare.com/d1/platform/pricing/)). | n/a | 50 queries per invocation | SQLite, no PostGIS. Row writes bind. |
| ↳ KV (Free) | 100k reads/day, **1,000 writes/day**, 1 GB ([doc](https://developers.cloudflare.com/kv/platform/limits/)) | | | Fine for "latest space-weather state" (288 writes/day at 5 min) |
| ↳ R2 (Free) | 10 GB-month, 1M Class A, 10M Class B ops/month, free egress ([doc](https://developers.cloudflare.com/r2/pricing/)) | | | Cold archive. **Whether a payment method is needed to enable R2 is UNVERIFIED** (sources conflict). |
| ↳ Queues / Durable Objects / Hyperdrive | Queues 10k ops/day. DO (SQLite) 100k req/day, 5 GB. **Hyperdrive on Free: 100k queries/day** ([pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Hyperdrive](https://developers.cloudflare.com/hyperdrive/platform/pricing/)) | | | Hyperdrive lets Workers use Neon or Supabase Postgres |
| **Netlify Free** | Credit-based: **300 credits**. Deploys cost 15 credits each, compute 10 per GB-h, bandwidth 20 per GB, 2 per 10k requests ([pricing](https://www.netlify.com/pricing/)). Whether credits reset monthly and what happens when they run out is **UNVERIFIED**. | Scheduled functions on all plans. **30 s limit.** Documented down to hourly; **sub-hourly is UNVERIFIED** ([doc](https://docs.netlify.com/build/functions/scheduled-functions/)). | 30 s (scheduled) | Workable, but the credit model makes $0 hard to predict. 20 production deploys use the whole allowance. |
| **Render Free** | Web service spins down after **15 min** idle and takes **~1 min** to start. **750 instance-hours/month** per workspace. Can be restarted at any time. Free Postgres **expires after 30 days** (1 GB) ([doc](https://render.com/docs/free)). | **No free cron jobs.** The cheapest cron is metered at $0.00016/min ([pricing](https://render.com/pricing)). | One instance, no persistent disk | Needs an outside pinger, and the 1-min cold start delays alerts. Only worth it for a .NET API. 750 h covers one always-on service (744 h in a 31-day month). |
| **Fly.io** | "Every new account starts on the Free plan." A personal org gets **$1 credit without a card, $5/month once a card is added**. "All organizations ... require a credit card on file" ([pricing](https://docs.fly.io/about/pricing)). The page's statements conflict. | Machines can run cron | Up to 3 machines | Not $0 without a card. Excluded. |
| **Deno Deploy** | Free: 1M requests/month, 10 h active CPU, 1 GiB KV. **Banner: "Deno Deploy will be sunset in April 2027"** ([pricing](https://deno.com/deploy/pricing)). Third-party reports tie this to Cloudflare acquiring Deno (Oct 2026) (**UNVERIFIED primary**). Deploy Classic shut down 2026-07-20 (per search excerpt). | `Deno.cron` | | **Excluded:** shuts down within ~5 months. |
| **GitHub Actions `schedule`** | **Public repo: standard runners free.** Private repo on GitHub Free: $12/month of included compute (≈2,000 Linux min at $0.006/min, my arithmetic) ([billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)). | Minimum **every 5 min**. "Can be delayed during periods of high loads", worst at the top of each hour, and "some queued jobs may be dropped". Runs only on the default branch. **Auto-disabled after 60 days without repo activity in public repos** ([doc](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)). | 6 h job limit (general knowledge, UNVERIFIED) | Fine for **hourly heavy batch** jobs and as a backup trigger. **Not** a reliable 5-min alert clock. Every-5-min in a private repo blows the minutes (288 runs/day × ≥1 min ≈ 8,600 min/month, assuming per-job rounding, which is UNVERIFIED). |
| **Supabase Edge Functions + pg_cron** | (See section 4.) Edge Functions: 500k invocations/month, **150 s wall time, 2 s CPU**, 256 MB ([Supabase limits](https://supabase.com/docs/guides/functions/limits)) | Supabase Cron runs "anywhere from every second to once a year". At most 8 concurrent jobs, ≤10 min each ([doc](https://supabase.com/docs/guides/cron)). Whether it's on the Free plan is **UNVERIFIED** on that page (pg_cron is a standard extension). | 2 s CPU is 200× Workers Free | Credible alternative scheduler plus DB in one place. Pausing after 1 week of inactivity is the risk; frequent cron traffic probably prevents it, but how "inactivity" is defined is **UNVERIFIED**. |

---

## 4. Databases at $0

| | Storage | Compute / ops | Idle behaviour | PostGIS | Notes |
|---|---|---|---|---|---|
| **Neon Free** ([pricing](https://neon.com/pricing), [plans](https://neon.com/docs/introduction/plans)) | **1 GB per project**, 20 GB per account, 100 projects (both pages read 2026-11-29; older Neon material said 0.5 GB) | **100 CU-hours/project/month** (= 400 h at 0.25 CU). Up to 2 CU. 5 GB egress. 10 branches. 6 h history. | Suspends after **5 min** idle; can't be disabled. Running out of CU-hours **suspends compute until next month**. Running out of storage blocks inserts, updates and deletes. No data is deleted. | Yes ("any Neon Project") ([doc](https://neon.com/docs/extensions/postgis)) | Fine for Postgres, but **CU-hours bind if anything polls it every few minutes** (see 4.2). |
| **Supabase Free** ([pricing](https://supabase.com/pricing)) | **500 MB DB**, 1 GB file storage, 5 GB egress, 2 active projects | Shared CPU, 500 MB RAM. Edge Functions 500k/month. | **Paused after 1 week of inactivity** | Yes (enable via dashboard or SQL; plan availability not stated on the page) ([doc](https://supabase.com/docs/guides/database/extensions/postgis)) | DB, cron, functions and auth in one place. The smallest storage of the Postgres options. |
| **Cloudflare D1** | 500 MB per DB, **10 DBs, 5 GB per account** | 5M rows read/day, **100k rows written/day** (indexes add writes) | None (serverless) | **No** (SQLite) | Next to the Workers code. Write budget binds. Sharding by year fits the 500 MB cap. |
| **Turso Free** ([pricing](https://turso.tech/pricing)) | 5 GB, 100 DBs | 500M rows read, **10M rows written per month**. Queries over the limit fail with `BLOCKED` ([docs](https://docs.turso.tech/help/usage-and-billing)). | Not stated | No (libSQL / SQLite) | Generous. A third vendor and SDK. |
| Render Postgres Free | 1 GB | n/a | **Expires after 30 days** | n/a | Excluded |

**Do we need PostGIS?** Probably not. With ~200 destinations, "which destinations are within the user's drive radius" is a haversine filter in application code or a precomputed `drive_minutes` matrix from the routing agent. PostGIS is available on Neon and Supabase if it's ever needed, but it shouldn't drive the choice of database.

### 4.1 Storage arithmetic for forecast snapshots

Assumptions, from the brief: 200 destinations × 24 hourly lead steps × 10 fields, re-issued every hour.
- Wide rows: 200 × 24 = **4,800 rows/hour → 115,200 rows/day → 42.0 M rows/year**.
- Postgres row estimate:
  - 24 B tuple header (23 + alignment) + 4 B line pointer.
  - `issued_at` 8 B + `destination_id` 4 B + `lead_h` 2 B + 10 × `real` 40 B ≈ 54 B of data → ~84 B on page.
  - A composite primary-key B-tree adds ~30–35 B.
  - Total **≈120 B/row**. This is an estimate from standard Postgres overheads, not a measurement.

| Layout | Rows / year | Est. size / year | Fits a free tier? |
|---|---|---|---|
| Naive: keep every wide row forever | 42.0 M | **≈5.0 GB** | **No.** That's 5× Neon (1 GB) and 10× Supabase (0.5 GB). D1 also fails on **writes**: 115,200 rows/day > 100k/day, before indexes. |
| Packed hot tier: one row per (destination, issue hour), 24×10 values as scaled `int16` in a 480 B blob/array | 1.75 M | ≈0.95 GB | Just barely, for one year on Neon only. Not enough. |

**Proposed retention and aggregation (fits every free DB tier for a year or more):**

| Tier | What | Retention | Rows | Size (est.) |
|---|---|---|---|---|
| T1 hot | Packed full-resolution issue: 1 row per (destination, issue hour), all 24 leads × 10 fields as scaled int16 (~480 B) | **7 days** rolling | 200 × 24 × 7 = 33,600 | **≈18–20 MB** steady state |
| T2 verification | 1 row per (destination, *valid* hour), **dark hours only** (sun < −12°; assume ~50% of hours averaged over the year, UNVERIFIED and latitude-dependent). Holds the forecasts that were made for that hour at leads {1, 3, 6, 12, 24 h} × 4 key fields (visibility %, cloud %, aurora probability, Kp) as an int16 array, plus the observed outcome when known. | 1 year in the main DB, then move to a per-year archive DB (or export) | 200 × 8,760 × 0.5 ≈ **876 k/year** | ≈120 B/row → **≈105 MB/year** |
| T3 calibration aggregates | Reliability bins: (destination or region, lead bucket, predicted-probability decile, month) → count, hits, sum of squared error | Forever | 200 × 5 × 10 × 12 = 120 k | **< 10 MB** |
| T0 cold (optional) | Full raw T1 issues as daily gzip NDJSON or Parquet in object storage (R2, Supabase Storage 1 GB, or Neon object storage 5 GB, which is new and **UNVERIFIED** in practice) | Forever | 365 files/year | ≈0.3–0.7 GB/year (compression ratio **UNVERIFIED**) |

**Year-one database footprint ≈ 20 + 105 + 10 ≈ 135 MB.** That fits Supabase (500 MB) for about 3 years and Neon (1 GB) for 6+ years. On D1 (500 MB per DB), put T2 in one DB per year: 10 DBs and 5 GB per account is ample.

**D1 write budget for this layout (per day):**
- T1: 4,800 inserts + 4,800 retention deletes (assuming deletes count as writes, UNVERIFIED).
- T2: 2,400 rows.
- Latest-state upserts: 200 destinations × 24 = 4,800.
- Space-weather state: 288 (or put it in KV).
- Total ≈ **17 k/day**, or ≈34 k/day if every write also touches one index. That's about **⅓ of the 100 k/day limit**.

### 4.2 Neon CU-hour arithmetic (the trap)

- Always-on at 0.25 CU: 0.25 × 730 h = **182.5 CU-h/month > 100**. Compute is suspended mid-month.
- Neon suspends after 5 min idle. Touching it **every 5 min** means it never sleeps.
- Every 15 min ≈ 40% awake ≈ 73 CU-h, which is tight.
- **Hourly batch only** ≈ 6 min awake per hour ≈ 73 h ≈ **18 CU-h**.
- **Rule:** if Neon is used, the 5-minute alert loop must not query it. Keep subscriptions, preferences and current forecasts in the edge store (KV, D1, or Worker memory/cache), and write to Neon only in the hourly batch.

---

## 5. Recommended $0 architecture

### 5.1 Recommendation: Cloudflare-first, with portable SQL

```
iPhone/Android PWA (static, Workers Static Assets)
   │  HTTPS (device-id + secret)                ▲ Web Push (APNs / FCM / Mozilla)
   ▼                                            │
Cloudflare Worker "api"  ──────────────► D1: devices, subscriptions, prefs, alerts_sent,
   ▲                                      destinations, latest forecasts (T1), T2, T3
   │ cron */5  "spaceweather-tick": fetch NOAA (small feeds) → KV latest
   │            → evaluate opportunities vs cached prefs → send pushes (deduped)
   │ cron 7 * * * * "weather-tick": per-destination weather → forecasts → T1/T2
   │ cron 30 3 * * * "housekeeping": retention, T3 aggregates, optional T0 export
   └── fallback/heavy path: GitHub Actions (public repo) hourly job → POST results to the Worker
```

- **Front end:** a static PWA (any framework) on Cloudflare Workers Static Assets. Static requests are "free and unlimited" and there is no non-commercial clause. Vercel Hobby is an equal front-end alternative if the user prefers Next.js, but with the non-commercial clause.
- **API, scheduler and push:** one Worker with 3 of the 5 free cron triggers.
  - **`*/5` for the alert loop.** Aurora substorms can rise and fade within the hour, so the 15-min-plus-jitter cadence of Vercel Hobby and the delays and drops of GitHub Actions are poor fits.
  - Avoid minute 0 for the hourly job (GitHub advises the same for its own schedules).
- **DB:** D1 for operational and calibration data, written as plain portable SQL (no SQLite-only tricks) so it can move to Postgres later.
- **Push:** a WebCrypto-based Web Push implementation running inside the Worker, with the VAPID private key in a Worker secret (`wrangler secret put`), never in the repo.

**Limits that bind first, in order:**
1. **Workers Free CPU: 10 ms per invocation.** Parsing large NOAA JSON (the OVATION grid is large; its size is for the space-weather agent to confirm), computing 200 destinations, and signing and encrypting each push all compete for that budget.
   - **Do a spike first:** deploy a tick with real feeds and read the CPU time in Workers logs.
   - If it doesn't fit, (a) move heavy hourly computation to GitHub Actions (public repo, no CPU limit) and have it POST compact results to the Worker, and/or (b) split the work across invocations via Queues (10k ops/day) or self-calls (whether each self-call gets its own CPU budget is **UNVERIFIED**), and/or (c) pay for Workers Paid (≈$5/month, **UNVERIFIED** this session).
2. **D1: 100k rows written/day.** Satisfied only with the packed layout in section 4.1 (≈17–34 k/day).
3. **Workers: 100k requests/day.** Not a concern for a personal or small user base (cron ≈ 312/day).
4. **KV: 1,000 writes/day.** Use KV only for the 5-min space-weather snapshot (288/day).

### 5.2 Alternatives (a real decision, listed with trade-offs)

| Option | Stack | Pros | Cons / binding limit |
|---|---|---|---|
| **A (recommended)** | CF Static Assets + Worker + Cron + D1 (+KV, optional R2) | 1–5 min cadence. No cold starts. No CU-hours. One vendor and one deploy. Commercial use not restricted on Free (not checked against the CF ToS). | 10 ms CPU. No PostGIS. SQLite dialect. `web-push` npm on Workers is unverified. |
| **A′** | Option A, but Neon Postgres (via Hyperdrive, 100k queries/day) holds T2/T3 and analytics. D1 or KV keeps the hot operational path. | Postgres plus PostGIS, and SQL analytics for calibration. Matches the user's existing Neon habit. | Two stores. Must keep Neon off the 5-min path (section 4.2). |
| **B** | Vercel Hobby (Next.js) + Vercel Schedules every 15 min + Neon | Matches recent habits. Generous 300 s functions. `web-push` npm runs on Node. | Schedules is **beta**. **15-min cadence with 15-min jitter.** 5,000 runs/month (one 15-min schedule plus an hourly one ≈ 3,600). 4 active-CPU-h/month. **Non-commercial only.** If you exceed a limit, you wait 30 days. |
| **C** | Supabase (Postgres + PostGIS + pg_cron + Edge Functions) + static front end | One platform. 2 s CPU per function. Cron down to seconds. PostGIS. | 500 MB DB. **Pauses after 7 days of inactivity** (cron traffic likely prevents it; UNVERIFIED). 2 active projects. Edge Functions run on Deno (Supabase-hosted, not Deno Deploy). |
| **D** | Render free .NET API + GitHub Actions pinger/cron + Neon | Uses .NET skills | Spin-down, ~1 min cold start, pinger needed. GitHub Actions schedule delays and drops. Neon CU-hours if pinged often. **Weakest for timely alerts.** |

### 5.3 Migration path if usage grows

1. **First paid step: Workers Paid** (price **UNVERIFIED**; ≈$5/month base by general knowledge). It removes the 10 ms CPU cap and raises D1 and KV quotas. No code changes needed.
2. If calibration analytics outgrow SQLite, add **Neon** (A′) for T2/T3 and analytics, and keep D1 for the hot path. Or move everything to Postgres; the SQL was kept portable.
3. If push volume grows to thousands of devices per tick, fan out through **Cloudflare Queues** (one message per batch of ~50 subscriptions). Use `Topic` coalescing, and respect APNs' 100-unacknowledged-requests guidance per HTTP/1.1 connection.
4. The front end is static and moves anywhere (Vercel, Netlify, GitHub Pages) without backend changes.

---

## 6. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| User never installs to the Home Screen | No push on iOS at all | Install guide first. Detect standalone mode. An in-app "tonight" view still works in the browser. |
| Safari revokes push permission | Silent loss of alerts | Always show a notification. Use the declarative payload so iOS 18.4+ displays it even if the service worker fails. Show "alerts healthy" status in the app (last successful push). |
| Subscription silently invalid (WebKit bug [273063](https://bugs.webkit.org/show_bug.cgi?id=273063) reports this for some users) | Missed alerts | Re-sync the subscription on every app open. Weekly low-urgency test ping, user opt-in only. Delete on 410. |
| Workers 10 ms CPU exceeded | Cron ticks fail | CPU spike before committing. GitHub Actions heavy path. Queues. $5 paid tier. |
| D1 daily write cap | All queries error until 00:00 UTC | Packed layout. Count writes in the tick and alert at 60%. Keep space-weather state in KV. |
| Neon CU-hours exhausted (if A′/B) | DB suspended until next month | Neon touched only hourly. Monitor CU usage. |
| GitHub Actions schedule delayed, dropped, or disabled after 60 days idle | Heavy batch stale | Use it only for non-urgent batch work. Add a staleness check in the Worker (fall back to the last good data and flag it in the UI). Keep the repo active (a scheduled commit is a known workaround but adds noise). |
| Vercel Schedules (beta) changes or Hobby non-commercial clause | Plan B breaks or is non-compliant | Prefer Option A. Keep the front end portable. |
| Deno Deploy sunset (Apr 2027) | n/a | Not used |
| Haptic hack patched (reported in iOS 26.5) | No haptics in expedition mode | Treat haptics as optional. Use visual and audio cues instead. |
| Storage eviction on iOS | Lost device id, so re-onboarding | `navigator.storage.persist()`, standalone display mode, settings export code |
| Provider limits change | Silent overage or suspension | Re-check this doc's figures before build and quarterly. Log usage counters. |
