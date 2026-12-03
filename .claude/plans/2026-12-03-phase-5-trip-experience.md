# Phase 5 — Trip experience (plan, 2026-12-03)

Branch `phase-5/trip-experience`, from the Phase 4 commit. Owner decisions: see the Phase 4 plan, plus
**alerts are an activity-only server trigger** (decided 2026-12-02). The full-engine alert loop of
TECHNICAL_ARCHITECTURE §8 / methodology §10.3 cannot run on Workers Free (the bundle build alone is 2.4 s of CPU).

Already built in Phase 1 (keep): expedition view, passenger screen, red-light mode, Wake Lock, window timeline,
conditions per slot, prepare/safety lists, local "Did you see it?" report.

## Contract between the two packages (agree before building)

```
POST   /v1/devices                     → 201 { deviceId, deviceSecret }   (secret shown once; KV keeps SHA-256 only)
                                         when the server has REGISTRATION_CODE set: Authorization: Bearer <code>, else 401
PUT    /v1/devices/:id/alerts          Authorization: Bearer <deviceSecret>
       { subscription: { endpoint, keys: { p256dh, auth } },
         kpThreshold: number (0–9),     // computed on the phone; no location is sent
         quietHours: { start: "HH:MM", end: "HH:MM", timeZone: IANA } | null,
         nightlyCap: 1–3 }              → 204
GET    /v1/devices/:id                 → { lastCheckedAt, lastSentAt, healthy }
POST   /v1/devices/:id/test            → 202 (≤ 3 a day per device)
DELETE /v1/devices/:id                 → 204 (erases device, subscription and prefs)
GET    /v1/ovation                     → SWPC ovation_aurora_latest.json passed through verbatim (no parse)
POST   /v1/devices/:id/outcomes        Authorization: Bearer <deviceSecret>; opt-in only: { siteId, night: YYYY-MM-DD,
                                         eye, camera, sky, methodVersion, stateShown, pShown|null, expedition: boolean }
                                         → 204 (an identical repeat is free; 3 writes per device and night, then 429;
                                         nights up to 2 UTC days back). (Changed 2026-12-03 after review: was the
                                         unauthenticated POST /v1/outcomes.)
GET    /v1/push/public-key             → { key, registrationCode: boolean } (key: base64url, Worker var VAPID_PUBLIC_KEY;
                                         registrationCode: whether POST /v1/devices needs the code, so the phone asks)
Eviction: a device whose pushes never succeeded (test or alert) within 48 h of registering, or have failed for 48 h, is
deleted. The phone should send a test alert when alerts are turned on, and re-register on 401.
Private key: Worker secret VAPID_PRIVATE_KEY (JWK or base64url d). Subject: Worker var VAPID_SUBJECT.
Push payload: declarative JSON (iOS 18.4+) { web_push: 8030, notification: { title, body, navigate, tag } }
plus the same fields for the service-worker push handler. ≤ 4 KB. Topic = night key.
```

Weather for the trip (owned by 5A, consumed by 5B): each live site gains
`weather?: { temperatureC: (number|null)[], windKmh: (number|null)[], provenanceId: string }`, one value per bundle
slot, from the deterministic forecast already fetched by the sky shards (add `temperature_2m` and
`wind_speed_10m` to that request; keep it ≤ 10 variables). Absent for replays/recorded data without it. 5A edits
packages/bundle and packages/core/src/types; 5B does not edit those files.

## 5A — Worker alerts, push, pass-throughs (backend agent)
- Device registry in KV: one key per device + one index key. Secrets hashed, constant-time compare, zod on
  every body, generic errors, deny by default. A global cap on new devices per day (no per-IP storage).
- **Alert tick** in its own cron minutes (e.g. `2-59/10`, a 4th trigger): read the space snapshot, decode only
  the SWPC 3-day Kp forecast and the latest observed Kp, compute tonight's expected maximum over the dark hours
  (Toronto night) and the observed value; for each device: fire when it reaches the device's `kpThreshold`
  (+ the 5-point-style margin of §10.3 translated to Kp: +0.33), outside quiet hours, under the nightly cap;
  upgrade only above the highest level already alerted that night; one "eased off" notice per alert after two
  consecutive ticks below threshold − 0.33. Text says it is activity only: "Activity is forecast to reach your
  threshold tonight. Open Aurora to check clouds." CPU: cap pushes per invocation (measure; spill to the next
  tick).
- Web Push: RFC 8291 aes128gcm + RFC 8292 VAPID (ES256 JWT) with WebCrypto, tested against the RFC 8291 worked
  example. 404/410 deletes the subscription.
- `/v1/ovation` pass-through (stream, no body read); `/v1/outcomes` store (one KV write each, keys by night).
- Admin read of outcomes: `GET /v1/admin/outcomes?night=` with `ADMIN_TOKEN` (Worker secret) for Phase 6.
- KV writes/day and lists/day stay within Free limits with arithmetic in a comment/test.

## 5B — Trip and alerts UI, core trip logic (frontend agent)
- `packages/core/src/trip/`: deterioration (§10.4), reroute suggestion rules (all five conditions, ≤ 2 per
  trip, total added drive ≤ 50%), wind chill (Environment Canada formula) and clothing bands, where-to-look
  (azimuth to the geomagnetic pole from the site, elevation of the expected oval edge from the kpReq viewing
  geometry), alert threshold for the device (the lowest kpReq at magnetic midnight among sites within the
  user's max drive). Property tests.
- Expedition: live re-evaluation every 10 min (live bundles only), deterioration notice and reroute card
  (UX_DESIGN "If it gets worse"), leave-by countdown before departure, temperature and wind chill at arrival and
  window start, clothing guidance, compass (DeviceOrientation, permission from a tap; graceful when absent),
  OVATION nowcast near the site, labelled "overhead probability, not visibility".
- Temperature and wind need `temperature_2m` and `wind_speed_10m` in the deterministic sky request: keep the
  request ≤ 10 variables so its Open-Meteo weight stays 1 (check and say).
- Route button: destination-only hand-off to Apple Maps / Google Maps (no ORS).
- Alerts settings: Home Screen install required (explain), permission from a tap, threshold shown in words,
  quiet hours, nightly cap, "Send a test alert", "alerts healthy, last checked HH:MM", delete everything.
  Service worker: `push` (always shows a notification) and `notificationclick` (opens the app).
- Outcome reports per methodology §12.1: eye yes/no, camera yes/no/not tried, sky clear/partly/clouded; asked at
  the site and again on the next open; stored locally; uploaded only if the user turns on "Share my reports"
  (off by default).

## Gate
- vitest + e2e + typecheck + lint green; mutation checks; push crypto verified against RFC test vectors.
- Deployed; VAPID private key and admin token set as Worker secrets (generated locally, never printed).
- Owner: install on iPhone Home Screen, enable alerts, receive a test alert (only the owner can do this).
- Privacy review: no coordinates server-side (alerts carry a Kp threshold only; outcomes carry a site id).
