# Aurora — Product Spec

> Status: Phase 0 draft, 2026-11-29. Owner: coordinator session. Read alongside
> [FORECASTING_METHODOLOGY.md](FORECASTING_METHODOLOGY.md), which defines every number this spec
> mentions.

## 1. The promise

**"Find me a place where I have a genuinely strong chance of seeing the aurora, and tell me exactly
when I should arrive."** If the evidence isn't there, say so.

Aurora is a **trip decision tool**. It is not a space-weather dashboard. Every screen answers one
question: *is this drive worth it, and if so, where and when?*

The product's defining property is **trust**. When honesty and a more impressive-looking number
conflict, honesty wins. That rule shapes every requirement below.

## 2. Who it is for

| Person | Situation | What they need |
|---|---|---|
| **The weekend hunter** (primary) | Lives in or near a city (launch region: southern Ontario). Will drive 1–6 h, but not for nothing. | A yes, no or not-yet, the place, when to leave, when to look. |
| **The opportunist** | Lives somewhere already dark-ish. Won't drive far. | "Look north between 11:40 and 1:10 tonight", or a quiet "not tonight". |
| **The passenger on an expedition** | Already on the road. | Is it still on? Is there a better place we can still reach? |

Out of scope for v1: astrophotography planning (camera settings, compositions), travel/hotel
planning, social features, and multi-night trips.

## 3. Core concepts (the words the app uses)

These terms are distinct and must never be shown interchangeably. Their exact definitions live in
FORECASTING_METHODOLOGY.md.

| Term | Meaning | Shown as |
|---|---|---|
| **Aurora activity** | How strong the aurora is forecast to be and how far south it reaches (Kp, OVATION, solar wind). It says nothing about whether *you* can see it. | "Activity: strong (Kp 6 forecast)" |
| **Sky conditions** | Cloud (low, mid and high layers), fog, precipitation, darkness, moon. | "Mostly clear 12:30–2:30" |
| **Sighting chance** | Estimated probability of a naked-eye sighting at *this place* during *this window*, given activity and sky conditions at your *arrival*. | "~45% (range 25–60%) · Experimental" |
| **Forecast confidence** | How much the evidence supports the estimate: forecast lead time, model agreement, data freshness, method maturity. Separate from the chance itself. | Low / Moderate / High, with reasons |
| **Viewing window** | The continuous period after arrival when conditions are expected to be best. | "12:30–2:30 AM (2 h)" |
| **Recommendation** | The trip verdict. It combines chance, window length, confidence and drive length. | One of the states in §5 |

**Experimental vs calibrated.** Until verification data supports it (see FORECASTING_METHODOLOGY.md §12), every sighting chance
is labelled **Experimental** and shown as a range, not a bare point number. The label is part of the
number, not a footnote.

## 4. Primary flows

### 4.1 First open (no account)
1. A short, atmospheric intro (one screen): what the app does, and that it never promises a sighting.
2. **Starting point:** use my location (one-time permission), or search a place, or drop a pin. The
   stored location is rounded (see §9).
3. **How far will you drive?** 1 h / 2 h / 3 h / 4 h / 6 h / custom.
4. Land on the map. The best opportunity, or a calm "nothing worth a trip tonight", sits in the
   collapsed sheet.

### 4.2 Checking tonight (the main loop)
Open → map centred on home with the drive-time area shaded → the collapsed sheet shows the single
best opportunity, or the app state (§6) → swipe up for the top destinations → tap one → the trip
briefing.

### 4.3 Trip briefing (destination selected)
For one destination:
- Recommendation state and the one-line reason.
- Sighting chance (range plus Experimental label) and **separately** forecast confidence.
- Leave by · Arrive · Viewing window (start, end, length) · Drive time.
- A timeline across the window: activity, cloud by layer, darkness and moon.
- **Why this destination?** A bulleted explanation generated from the actual inputs.
- Access notes: parking, hours (or "hours unknown"), and data confidence about access.
- Sources and freshness: each input's provider, issue time and age. Stale inputs are flagged.
- Actions: **Start expedition**, **Open route in Maps**, **Share**.

### 4.4 Alerts
The user sets: max drive, minimum sighting chance, minimum window length, preferred hours
(e.g. "not after 2 AM"), and alert style. Alerts fire only when an opportunity meets **all** criteria
**and** clears the confidence bar for its drive length (§5). Rules against noise:
- One alert per opportunity (same night and destination cluster). A follow-up only on a material
  change: upgraded, downgraded or cancelled.
- Quiet hours respected, with an "override only for Exceptional" option.
- A daily cap (default 2) and a cool-down between alerts.
- Every alert deep-links into the trip briefing as it stands *now*, never a cached copy.

Platform limits that shape this (iOS Home Screen web push only, no background sync) are covered in
TECHNICAL_ARCHITECTURE.md.

> **As built in Phase 5 (owner decision 2026-12-02): alerts are activity-only.** The full-engine alert loop cannot
> run on Workers Free, so the rules above are not what the server checks:
> - The phone works out a **Kp threshold**: the lowest activity needed at magnetic midnight, in a dark, moonless
>   sky, at any site within the max drive (sites closed at night or needing a permit are left out). It is recomputed and
>   re-synced on every app open. The server never sees a location, a chance, a window or a state.
> - The server fires when the SWPC forecast or the observed Kp reaches that threshold, outside quiet hours, under
>   a nightly cap (1–3, default 2). The text says it is activity only: "Open Aurora to check clouds."
> - There is no "override only for Exceptional", no minimum-chance or window criterion and no cool-down beyond the
>   cap. A tap opens the app at the main view, which evaluates everything (clouds included) as it stands now.
> - Settings (in Preferences): an explanation that Home Screen install is required on iPhone, permission from a
>   tap, the threshold in words and Kp, quiet hours, the nightly cap, "Send a test alert", "alerts healthy, last
>   checked HH:MM", and "Turn off and delete everything".

### 4.5 Expedition mode
After **Start expedition**:
- A distinct full-screen, passenger-oriented view: destination, ETA, time to window start, the
  latest forecast for the window, temperature and wind chill, clothing and safety guidance.
- The forecast refreshes on a schedule. A **material deterioration** (state drops a level, or the
  window shrinks below the user's minimum) produces a clear notice and, if one exists, a **reroute
  suggestion**: a destination still reachable before the window ends that is clearly better than the
  current one by enough margin to justify the change.
- **Driver safety:** large type and no dense interaction. The first screen says it is for
  passengers. Speed-based lockout is not possible reliably in a PWA, so the app never asks for input
  in response to an alert. Alerts are glanceable; decisions are made when stopped.
- **At the site:** a red-light/dim mode, where to look (bearing and elevation of the expected
  aurora), and a quick "Did you see it?" outcome report (yes naked-eye / camera only / no / clouded
  out). This is the beginning of calibration data (FORECASTING_METHODOLOGY.md §12).

> **As built in Phase 5:**
> - Live trips are re-checked every 10 minutes from an **estimated** position: the time since you left, along the
>   straight line to the destination. Aurora does not read GPS during a trip. Until "Leaving now" is tapped, the
>   leave-by time is taken as the departure. Recorded and replay trips keep their simulated clock and never update.
> - Reroute suggestions follow FORECASTING_METHODOLOGY §10.4 and are shown only after a deterioration notice.
>   Sites posted closed at night or needing a permit are never suggested.
> - The report asks the three §12.1 questions instead of one four-way choice: seen by eye (yes/no), camera
>   (yes/no/didn't try), sky (clear/partly/clouded out). Live trips are asked again on the next app open after the
>   arrival time. Reports from the Phase 1 format were migrated on the device; nothing was dropped.
> - Where to look: the bearing toward the geomagnetic pole and the height of the expected lower edge from the
>   `kpReq-v0` table plus the 110 km viewing geometry, or "north, low" when an input is missing.
> - Temperature and wind chill (Environment Canada formula, defined only at ≤ 10 °C and ≥ 5 km/h) come from the
>   live sky forecast; replays and recordings say "No temperature forecast in this data".
> - Route hands the destination (only) to Apple Maps on iOS and Google Maps elsewhere.

## 5. Recommendation states

States are derived from the methodology. They are not marketing labels. Each has an explicit,
versioned rule in FORECASTING_METHODOLOGY.md §10.2. Summary:

| State | Meaning in plain words |
|---|---|
| **Can't tell yet** | Inputs are missing, stale or contradictory. The app explicitly declines to judge. |
| **Not worth the trip** | Activity, sky or darkness rules it out, or the opportunity is too short. |
| **Conditions developing** | Something is building (e.g. a storm watch, a CME en route) but it is too early or too uncertain to act on. |
| **Possible opportunity** | Worth watching; worth a short drive for keen people. |
| **Promising opportunity** | A reasonable chance with a usable window. |
| **Strong opportunity** | Good chance, a solid window, adequate confidence for this drive length. |
| **Exceptional opportunity** | High chance, a long window, high confidence. Rare by design. |

**Drive length raises the bar.** Requirements for each state scale with drive time: a 6-hour drive
needs a higher sighting chance, a longer window *and* higher confidence than a 30-minute drive to
earn the same state. An optimistic but poorly supported forecast can never produce Strong or above
for a long drive.

## 6. App states (the whole app's mood)

| App state | Trigger | Feel |
|---|---|---|
| **Quiet** | No destination in range above "Not worth the trip" for the next ~24 h | Calm, dim, reassuring: "Nothing worth a trip tonight. We're watching." |
| **Monitoring** | Elevated activity forecast or an official watch, but no viable destination yet | Subtle motion; shows what is being watched and when it will be re-evaluated |
| **Opportunity developing** | At least one destination at Possible or Promising | The aurora accent warms; the map lights up the candidates |
| **Opportunity** | A destination meets the user's alert criteria | Full aurora palette, the best destination is promoted, an alert is sent if enabled |
| **Expedition** | The user started a trip | A distinct mode (§4.5) |
| **Stale / offline** | Key inputs are older than their freshness limit, or no network | An explicit banner. Estimates are withheld or greyed, never shown as live. |

## 7. Preferences

| Preference | Default | Notes |
|---|---|---|
| Starting point | — | Rounded to ~1 km (§9) |
| Max drive | 3 h | 1, 2, 3, 4, 6 h or custom (30 min–8 h) |
| Minimum sighting chance for alerts | Strong-or-better state | A raw % threshold is also offered, with a note explaining it is experimental |
| Minimum viewing window | 45 min | |
| Preferred hours | none | e.g. "arrive by 1 AM" |
| Departure earliest | now | Lets a user plan "after work at 6 PM" |
| Alerts | off until asked | Push permission is requested only from an explicit tap |
| Units | auto (km/°C in Canada) | |

Preferences live on the device. They are synced to the server only if alerts are enabled, and then
only what alert evaluation needs.

## 8. Honesty requirements (non-negotiable)

1. **No invented data.** If an input is missing, the output says so. No defaults stand in for
   forecasts.
2. **No KP-as-percentage.** Kp is an activity index, not a visibility probability.
3. **No point probabilities without a range** while the method is uncalibrated.
4. **Experimental until verified.** The "calibrated" label requires a pre-registered verification
   result (FORECASTING_METHODOLOGY.md §12.3). It is a data-driven switch per region and lead-time band, not a
   marketing decision.
5. **Freshness is visible.** Every number has an age. Past its freshness limit, a number is either
   recomputed or visibly marked stale.
6. **Explainability.** Every recommendation can show *why*, from the stored inputs, with sources.
7. **Every forecast is logged** with its inputs and method version so it can be verified later.
8. **No false precision.** Show chances rounded to 5%, departure times to 5 min, and windows on the 30-minute slot grid, because
   the inputs are coarse (e.g. Kp is 3-hourly).

## 9. Privacy

- Usable without an account.
- The home location is stored on the device. When it is sent to the server (for alerts or routing),
  it is rounded to a ~1 km grid cell, and only the cell is stored.
- Live location in expedition mode stays on the device. Routing requests send rounded coordinates
  where the provider allows.
- Outcome reports store the destination id and time, never a precise user track.
- Push subscriptions are keyed by a random device id. Deleting the app's data from Settings deletes
  the server record.
- Phase 5: alerts send a Kp threshold, quiet hours, a nightly cap and the push subscription; no location, not even
  rounded. Outcome reports are uploaded only when the user turns on "Share my reports" (off by default), and then
  only the site id, the night and the answers, sent with the phone's random device credentials. With alerts off,
  turning sharing on registers the phone (no push subscription); turning it off deletes that record. The server drops
  a device with no accepted push within 48 h, so turning alerts on sends a test alert at once, and an evicted device
  is registered again on its next call (with the registration code, if the server requires one, kept on the phone).

## 10. Success measures

| Measure | Why it matters |
|---|---|
| Forecasts logged with complete provenance: 100% | The basis of all future calibration |
| Alert precision (share of alerts where the opportunity held to arrival) | Trust; measured from outcome reports and re-forecasts |
| Brier score and reliability per lead-time band (once there is enough data) | Whether the chances mean what they say |
| Share of sessions with stale data shown as live: 0 | Trust |
| Time from open to a clear answer < 3 s on 4G | Usability |

## 11. Non-goals for v1

Accounts and social features, astrophotography tools, trip lodging and fuel planning, regions
beyond the launch area's routing and destination data (the architecture is global; the curated data
is not), and native apps.
