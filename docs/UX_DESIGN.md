# Aurora — UX Design

> Status: Phase 0 draft, 2026-11-29. Product rules are in [PRODUCT_SPEC.md](PRODUCT_SPEC.md).

## 1. Principles

1. **The map is the app.** There are no tabs, no hamburger menu and no dashboard. Everything else
   is a sheet, a floating control or a mode layered over the map.
2. **One answer first.** The collapsed sheet always holds a single, readable verdict: the best
   opportunity, "nothing worth a trip tonight", or "can't tell yet".
3. **Honesty is visible design.** Ranges, the Experimental label, confidence and data age are
   first-class elements, designed as carefully as the headline number, never as grey fine print.
4. **Calm by default, alive when it matters.** The interface's energy follows the app state
   (Quiet → Opportunity). Most nights are quiet, and the app should feel good to open anyway.
5. **Static layout.** Elements keep their size and position. The sheet has fixed detents and never
   sizes itself to its content. Lists scroll inside fixed regions. Numbers update in place in
   fixed-width tabular figures. Skeletons match the final layout exactly.
6. **Glass only on chrome.** Translucent material is for floating controls, the sheet and toasts.
   Content inside the sheet uses flat, opaque fills. Nested glass costs frames and looks muddy.

## 2. Screen anatomy (one screen)

```
┌─────────────────────────────────┐
│ ◉ status pill        ⚙ ︎ (glass) │  ← safe-area top: app-state pill (left), preferences (right)
│                                 │
│        MAP (full bleed)         │  ← dark custom style; drive-time area; destination markers
│    · ·   ◆ 62%   ·              │     markers carry their state colour, the best one is labelled
│        ◆ 41%      ⌂ home        │
│                                 │
│            ⊕ layers  ◎ locate   │  ← floating glass buttons, above the sheet
├─────────────────────────────────┤
│ ▔▔                              │  ← sheet grabber
│ STRONG OPPORTUNITY · Experimental│
│ Killarney area      ~55% (40–65)│  ← collapsed detent: verdict, place, chance + range
│ Leave 8:10 · Look 12:30–2:30    │
└─────────────────────────────────┘
```

### Floating chrome
- **Status pill** (top-left): app state plus the data age ("Monitoring · updated 4 min ago"). It
  turns amber when stale. Tapping it opens a "What we're watching" panel (activity, official
  watches, next refresh).
- **Preferences** (top-right): opens the preferences sheet (start point, drive time, thresholds,
  alerts).
- **Layers** (bottom-right, above the sheet): toggles for clouds at window time, light pollution,
  the drive-time area, and the aurora oval/view line. At most two overlays at once, to keep the
  map legible.
- **Locate**: recentre on home.

### Sheet detents (fixed heights, not content-sized)
| Detent | Height | Content |
|---|---|---|
| **Collapsed** | 152 px + safe area | Verdict, best destination, chance + range, leave/look times. In Quiet: a calm message and the next check time. |
| **Half** | 50% of the viewport | Ranked destinations (up to 8, scrolling inside), each row showing state, place, chance, window, drive time. Sort: Best / Closest / Longest window. |
| **Full** | 92% of the viewport | The trip briefing for the selected destination (scrolls inside). |

Tapping a marker moves the sheet to Full with that destination's briefing, and the map eases to
frame home, route and destination in the visible area above the sheet. Dragging down returns to
Half and restores the previous map camera.

## 3. The trip briefing (Full detent)

In order, top to bottom:

1. **Verdict header**: the state, the place name and a one-line reason ("Clear skies and strong
   activity overlap your arrival"). Actions: Start expedition (primary), Route, Share.
2. **The timeline strip**, the signature element. A horizontal strip from departure to the end of
   night, with lanes:
   - drive (departure → arrival),
   - darkness (twilight gradient, moon up/down),
   - cloud (low, mid and high as three thin bands, opacity = cover),
   - activity (forecast band, widening with uncertainty),
   - the **viewing window** highlighted as a glowing aurora-green span.
   Fixed height. Scrubbing shows the values at that time.
3. **Numbers row** (fixed-width tiles): Sighting chance (range plus Experimental) · Confidence
   (Low/Moderate/High) · Window length · Drive time.
4. **Why this destination?** Bullets generated from the inputs, each with a small source chip.
5. **What could go wrong**: the main risks in plain words ("Activity forecast is 9 h ahead; these
   are often wrong by a category", "High cloud may thicken after 2 AM").
6. **At the site**: access type, parking, hours or "hours unknown", the northern horizon, the
   nearest services (if the data has them). Safety notes.
7. **Sources & freshness**: each input with its provider, issue time, age and a stale flag. The
   method version and calibration status.

## 4. App states: visual and interaction treatment

| State | Map | Sheet | Accent | Motion |
|---|---|---|---|---|
| Quiet | Dim; markers hidden except dark-sky reference points | "Nothing worth a trip tonight. Next check 9:40 PM." | Desaturated teal | None |
| Monitoring | The oval/view-line layer is shown if relevant | What's building and when it will be re-evaluated | Teal | A slow breathing pulse on the status pill |
| Developing | Candidate markers appear | Top candidates (Half by default if opened from an alert) | Green rising | A soft shimmer on the best marker |
| Opportunity | The best destination is labelled and its route is drawn | Verdict leads; Start expedition is prominent | Full aurora green → violet | One gentle haptic tick on first display |
| Expedition | A distinct mode (§5) | — | — | — |
| Stale/Offline | Markers greyed with a hatched overlay | Banner: "Forecast from 7:12 PM, 3 h old. Not current." Estimates withheld if past the hard limit. | Amber | None |
| Can't tell | Markers greyed | "We can't give a reliable answer right now", plus the reason (e.g. "solar wind data unavailable") | Neutral | None |

The aurora palette is never used decoratively in Quiet or Can't-tell states. Colour means signal.

## 5. Expedition mode

A different visual register: near-black, large type, minimal chrome, landscape-safe.

- **Header**: destination, ETA, and a countdown to the window.
- **The verdict now**: the latest state, with an arrow if it changed since departure.
- **Window outlook**: the compact timeline strip, from now to the end of the window.
- **Conditions at arrival**: temperature, wind chill, cloud, moon.
- **Prepare**: a clothing checklist from the forecast temperature and wind chill; safety notes
  (tell someone your plan, fuel, wildlife and roads, don't stop on highway shoulders).
- **If it gets worse**: a reroute card appears only when a better reachable option exists. It shows
  both options side by side with the arrival time and window for each.
- **At the site** (auto-switch on arrival): a red-light mode toggle (deep red on black,
  minimum brightness), where to look (a compass arrow to magnetic north-ish, with expected
  elevation), Screen Wake Lock (where supported), and **Report** (Saw it naked-eye / Camera only /
  Nothing / Clouded out).
- **Driving:** the first view says "For passengers". No input is ever required in response to an
  update. Updates are a single glanceable line.

> **As built in Phase 5:**
> - **Before departure:** a leave-by card ("Leave by 10:20 PM · in 13 min") with a "Leaving now" button. Without the
>   tap, the leave-by time counts as the departure.
> - **If it gets worse:** a fixed-height amber line ("Got worse: Promising → Developing", "Window now 30 min, under
>   your 45 min minimum" or "Can't tell right now"), with no controls in it. The reroute card below it shows the
>   current and the suggested site side by side (state, arrival, window, chance), the added drive, "Decide when you
>   are stopped", and two optional buttons: Switch, and Route for the new site.
> - **What to wear:** "Feels like −20 °C at its coldest · Moderate risk" plus advice, from the colder of arrival and
>   window start, banded by Environment Canada's wind-chill risk categories.
> - **Where to look:** an arrow that turns with the phone compass where one is available (iOS asks from a "Use
>   compass" tap); without one, the bearing in words. The text names the forecast Kp and time it comes from.
> - **OVATION** (live trips, near or at the site): one fixed line titled "Overhead probability from NOAA OVATION, not
>   a sighting chance", withheld past 30 minutes old.
> - **Report:** three short questions (eye, camera, sky). Live trips are asked again in a dialog on the next open.
> - **Alerts settings** live in the preferences sheet: what activity-only means, the Home Screen requirement on
>   iPhone, the threshold in words and Kp, quiet hours, a nightly cap, test, health and delete. Status messages
>   sit in a fixed two-line slot. "Share my reports" (off by default) sits below them.

## 6. Visual language

### Colour tokens (dark only; the app is a night tool)
| Token | Value | Use |
|---|---|---|
| `--night-0` | `#05070D` | App background, map land base |
| `--night-1` | `#0A1020` | Sheet base (opaque content areas) |
| `--night-2` | `#121A2E` | Rows, tiles |
| `--ink-hi` | `#E8EEF8` | Primary text |
| `--ink-mid` | `#9AA8C0` | Secondary text |
| `--ink-low` | `#5D6A82` | Tertiary text, hairlines |
| `--aurora-green` | `#4CF2A0` | Viewing window, Strong/Exceptional |
| `--aurora-teal` | `#2BC4C9` | Monitoring, Possible |
| `--aurora-violet` | `#9B7BFF` | Exceptional accents, upper-aurora gradient |
| `--signal-amber` | `#FFB547` | Stale, warnings |
| `--signal-red` | `#FF5D6C` | Errors only (never "not worth it"; that is neutral) |
| `--glass` | `rgba(16,24,44,.62)` + blur 24 px + saturate 140% | Floating chrome |

State colours map to aurora intensity, not traffic lights. "Not worth the trip" is neutral grey,
not red: it is a normal answer, not an error.

Contrast: all text ≥ 4.5:1 against its actual background (sheet base, not the map). The chance
number is also expressed in words (state), so colour is never the only carrier.

### Typography
System stack: `-apple-system, "SF Pro Text", "SF Pro Display", "Segoe UI Variable Text",
"Segoe UI", Inter, system-ui, sans-serif` (SF on Apple devices via the system font, so there are no
licensing issues). Numbers use `font-variant-numeric: tabular-nums`. Sizes follow iOS Dynamic Type
steps (Large Title 34, Title 2 22, Headline 17 semibold, Body 17, Footnote 13, Caption 12). There
is no web-font download in the critical path.

### Material and motion
- Glass: on a `::before` behind content, hairline top highlight, 22–28 px radius on the sheet,
  pill-shaped buttons. Fallbacks for `prefers-reduced-transparency`, `prefers-contrast` and
  `@supports not (backdrop-filter)` use solid `--night-1`.
- Motion: spring easing for sheet and camera moves; `prefers-reduced-motion` turns movement into
  cross-fades. No looping animation except the Monitoring pulse (which also stops under reduced
  motion).
- Haptics: iOS web has no Vibration API. Use the native-switch tap technique only on real taps
  (state-change acknowledgement, sheet snap). Android uses `navigator.vibrate` sparingly.

### Map style
A custom MapLibre style built for night:
- Land `#070B14`, water `#03050A` with a faint teal edge (lakes matter: north-facing shores are
  viewing spots).
- Roads in low-contrast blue-grey. Highways slightly brighter, because they are the route context.
- Labels sparse: cities and towns only at low zoom, in `--ink-mid`.
- Parks and protected areas in a very dark green tint (candidate context).
- The drive-time area is an inner glow edge, not a filled blob.
- Light pollution overlay: a cool-to-warm ramp at low opacity (darker = better = more
  transparent).
- Cloud overlay: white with opacity = cover, at the *window time* of the selected destination
  (not now). It is labelled with its valid time.

## 7. Loading, empty, error and stale

- **First load**: the map renders from cached tiles immediately; the sheet shows a skeleton of the
  collapsed detent (same height, same rows).
- **Computing**: "Checking 143 places within 3 h…" in the collapsed sheet, at a fixed height.
- **Offline**: last-known results greyed with their age; no chances shown past the hard freshness
  limit.
- **Location denied**: search or drop a pin. The app stays fully usable.
- **Provider failure**: the specific input named, with the state downgraded to Can't tell when it is
  a required input.

## 8. Accessibility

VoiceOver labels on markers ("Killarney area, Strong opportunity, about 55 percent, window 12:30 to
2:30"), a list alternative to the map (the Half detent is a full list), Dynamic Type up to XL
without clipping, hit targets ≥ 44 pt, and the red-light mode doubles as a low-glare mode.

## 9. iOS PWA feel checklist

`viewport-fit=cover` with safe-area padding; `apple-mobile-web-app-status-bar-style:
black-translucent`; manifest `display: standalone`, dark `background_color`; splash images;
`overscroll-behavior: none`; no text selection on chrome; `touch-action` set on the map and sheet
so gestures don't fight; an install prompt card (iOS has no install event, so it shows instructions
for Share → Add to Home Screen, once and dismissible); push permission asked only from an explicit
"Turn on alerts" tap inside the installed app.
