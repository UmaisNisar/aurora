# Aurora — Forecasting Methodology

> Status: Phase 3, method version **`m1` (experimental)**, revision 3 (2026-12-01; see the changelog at the end).
> Evidence base: [research/space-weather-and-probability.md](research/space-weather-and-probability.md),
> [research/weather-darkness-light.md](research/weather-darkness-light.md).
> Every tunable value lives in one versioned config file (`packages/core/src/method/m0.ts`), and
> every value marked *prior* is a guess waiting for calibration. Changing any value bumps the method
> version.

## 1. What we are estimating

**Event E(d, W):** a dark-adapted observer at destination *d* sees aurora **with the naked eye**,
above their local horizon, at least once during window *W*.

The **sighting chance** is our estimate of P(E(d, W)), **evaluated for the window that begins after
the user's estimated arrival**. It is never evaluated at the time the app is opened, unless the
user is already at the site.

"Naked eye" is deliberate. Phone cameras routinely record aurora that eyes cannot see at
sub-auroral latitudes, so a camera-visible estimate would be a different, higher number. Outcome
reports record eye and camera separately (§12).

## 2. What the evidence allows today

1. **No data source estimates ground visibility.** OVATION gives a biased model probability of aurora
   *overhead* (it under-predicts occurrence by ×1.1–6; Mooney et al. 2021). Kp is an activity index.
   Going from activity to "visible from this car park" is our own model, and it is labelled as ours.
2. **Activity forecasts beyond ~1 hour are weak.**
   - L1 solar-wind lead time is about 30–90 min.
   - Beyond that, only the SWPC 3-day Kp (point values) and the GFZ Kp/Hp30 ensembles (10 runs,
     72 h) reach arrival time.
   - SWPC's own 2013 verification showed day-1 to day-3 maximum-Kp skill at or below climatology.
3. **Cloud forecasts lose skill quickly.** Positive skill for instantaneous cloud runs only to about
   days 2–3. Low cloud is the least skilful. Window averages and ensembles help.
4. **There is no outcome data yet.** Site-level calibration will take years. Components can be
   verified much sooner (§12.2).

So in `m0` the sighting chance is an **experimental, model-based estimate**. It is shown with a
plausible range and the Experimental label, alongside its components. Whether to show a number at
all before calibration is an open decision (§14, Q1).

## 3. Structure: components first, combination second

All components sit on a **30-minute slot grid**, and each carries provenance (§11).

| # | Component | Per slot *s* at site *d* | Nature | § |
|---|---|---|---|---|
| A | **Activity needed** `kpReq(d, s)` | Kp level at which aurora becomes naked-eye visible from *d* in slot *s* | Our physical/empirical model | 4 |
| B | **Activity scenarios** `{k_i}` | Whole Kp trajectories (forecast members + climatological members) | External forecasts + history | 5 |
| C | **Sky scenarios** `{c_j}` | Whole effective-cloud trajectories (forecast runs + climatological members) | External forecasts + history | 6 |
| D | **Darkness, moon, time of night** | Deterministic | Computed | 7 |

B and C are sets of **coherent trajectories**. That is how persistence is handled (§8.1).

## 4. Component A: activity needed (`kpReq`)

### 4.1 Inputs
- **AACGM-v2 magnetic latitude** of the site at 110 km. It is precomputed into a 1° lookup grid with
  Python `aacgmv2` and refreshed yearly. A dipole is off by ~6° in western Europe. Reference values:
  Toronto 52.5°, Algonquin 54.2°, Sudbury 55.3°, Timmins 57.2°, Moosonee 59.9°.
- **Northern horizon** `e_h`: 5° by default, 3° where the water-to-north score shows an open lake
  horizon. Trees are unknown, and the UI says so.
- **Sky brightness** per slot: light-pollution class (precomputed), moon (§7), twilight (§7).
- **Magnetic local time** (MLT) of the slot. Ontario's magnetic midnight is close to local midnight.

### 4.2 Base model `kpReq-v0` (provisional, explicitly heuristic)
NOAA's G-scale "has been seen as low as" table is the only verified Kp→latitude mapping:
Kp 6 → 55°, 7 → 50°, 8 → 45°, 9 → 40° (geomagnetic). Those are **extremes**. So:

1. **Piecewise-linear** through those points for Kp 6–9. Below Kp 6, a *prior* slope of 2° per Kp:
   Kp 5 → 57°, Kp 4 → 59°, Kp 3 → 61°. NOAA gives no latitude for G1, and this extension is a
   guess.
2. **Typicality offset** δ (*prior*, median 1.5°, band 0°–3°). The typical naked-eye limit is poleward
   of the extreme: `mlat_vis(Kp) = table(Kp) + δ`. Invert it to get the base `kpReq`.
3. **Outside the table:**
   - Sites poleward of `table(3) + δ` get `kpReq = 3` and the flag `outside-model-range`, and their
     confidence is capped at Low.
   - Above Kp 9 there is nothing to extrapolate. Sites equatorward of `table(9) + δ` are "not
     reachable by this model" and get no state above Not worth the trip.

### 4.3 Slot adjustments: one function, explicit stacking
`kpReq(d, s) = base + skyPenalty(d, s) + mltPenalty(s)`. All values are *priors*.

| Term | Values |
|---|---|
| Moon | negligible 0 · some 0.33 · bright 0.67 (classes in §7) |
| Light pollution | Bortle-est ≤ 3: 0 · 4: 0.33 · ≥ 5: 0.67 |
| Twilight | sun between −12° and −18°: 0.33 · fully dark: 0 |
| Open water to the north | −0.33 |
| **skyPenalty** | the sum of the four terms above, **capped at +1.0** (they overlap: one bright sky) |
| mltPenalty | slot MLT within 21–03: 0 · 19–21 or 03–05: 0.33 · otherwise 0.67 (the oval is farthest equatorward around magnetic midnight) |

Every term appears once. No other section adds to `kpReq`.

**Phase 1 specifics:**
- **Light pollution not yet assessed** (`bortleEst = null`, until the atlas arrives in Phase 4): the
  light-pollution term uses 0.33 for the point value. The sensitivity range adds corners {0, 0.67},
  and the briefing says "Light pollution not yet assessed here".
- **MLT (`m1`):**
  - The AACGM pipeline stores a per-site offset `mltOffsetH`. It is the mean of (AACGM-v2 MLT − local
    apparent solar time) over the night hours of a year.
  - The engine adds it to local apparent solar time, computed with the Spencer equation of time, mirrored in
    `pipelines/aacgm/add_mlat.py` and `packages/core/src/visibility/mlt.ts`.
  - Against aacgmv2 it is within 0.35 h; local mean solar time, used in `m0`, was off by up to 0.8 h. The
    remaining ±0.3 h comes from the dipole geometry and is the same for every site.
  - A site without an offset falls back to local mean solar time.

### 4.4 Replacement tried in Phase 3, and rejected ("Strong" and above stay disabled)
**What was tried:**
- The Starkov (1994) boundary model, taken from Sigernes et al. 2011 and cross-checked against three other
  transcriptions (`docs/research/kpreq-v1-sources.md`);
- plus the viewing geometry: 6.7° of reach at a 5° horizon and 8.0° at 3°, for a 110 km lower border;
- compared with `v0` and with Case et al. 2016 (`docs/research/kpreq-v1-comparison.md`).

**Rejected (owner decision, 2026-12-01):**
- Starkov's Kp→AL relation saturates near Kp 8.8, so the oval boundary stops moving above about Kp 7. That puts
  southern Ontario out of reach even at Kp 9, which 10–11 May 2024 disproves.
- The diffuse-aurora variant is far too optimistic: Kp 4 at Pinery.
- Two coefficient cells are also unresolved.

`m1` therefore keeps `kpReq-v0` with the per-site MLT above. The next upgrade needs outcome data: fit δ and the
penalties to Aurorasaurus reports (§14, Q4) or to the expedition cohort (§12.1). The comparison suggests the
2°/Kp prior below Kp 6 may be too pessimistic for northern and open-horizon sites. That is the first thing to
test.

## 5. Component B: activity scenarios

### 5.1 Regimes by lead time (slot time − now)
| Regime | Lead | Forecast scenarios | State limit |
|---|---|---|---|
| Nowcast | ≤ 45 min | **Persistence**: the latest observed Hp30/Kp held constant (1 scenario, weight 0.5), plus the GFZ members (0.5 total). OVATION's oval edge relative to the site is shown as context, not used as a probability. | none |
| Short range | 45 min – 72 h | **GFZ Kp ensemble** (10 members, weight 0.08 each = 0.8) and **SWPC 3-day Kp** (weight 0.2) | none |
| Beyond | > 72 h | none | **Can't tell yet** ("too far ahead"), with the 27-day outlook as context |

### 5.2 Rules
- **Scale.** The threshold test uses **3-hourly Kp** (GFZ Kp members and SWPC), because `kpReq-v0`
  is built on Kp. A 3-h block that passes makes all six of its slots *eligible*. The minutes come
  from presenceFraction (§8.2), not from six full slots.
  - Hp30 is not compared with `kpReq` in `m0`. Its 30-min peaks would cross the threshold more often
    than the 3-hour Kp the table was built on, biasing the chance upward.
  - Hp30 is used for the nowcast persistence and for the timeline display.
- **Spacecraft rows:** use only `active: true` (SWPC mixes SOLAR-1, ACE and IMAP).
- **GFZ missing or past its hard limit:** SWPC becomes the only forecast member. The state is
  **capped at Conditions developing** and confidence at Low, because SWPC's skill beyond a day is at
  or below climatology. If both are missing, the result is **Can't tell yet**.

### 5.3 Climatological activity scenarios (the baseline that replaces post-hoc shrinkage)
- **Source:** historical **GFZ definitive Kp** trajectories (CC BY 4.0, since 1932), taken from the
  same local time of night and calendar window (±30 days), across years. N = 60 sampled nights.
  They pass through exactly the same pairing as the forecasts. Moon, darkness, MLT and the slot
  structure therefore apply identically, because they come from *tonight's* geometry. Only the
  activity trajectory is historical.
- **Weight** λ_act(L), where L = lead to the window start: 0.10 (≤ 3 h), 0.25 (≤ 24 h), 0.45
  (≤ 72 h). *Priors*. Forecast members share the remaining 1 − λ_act.
- **Until these tables are built (Phase 3):** no climatological members. Confidence is capped at Low,
  and the "range" (§8.4) uses the widened variant.

## 6. Component C: sky scenarios

- **Deterministic runs** via Open-Meteo:
  - `gem_seamless` and `gfs_seamless`, with total/low/mid/high cloud and visibility.
  - **Effective cloud** `ceff = max(low, mid, 0.5·high)` (*prior*: thin cirrus dims, low/mid blocks).
- **ECMWF ENS** (51 members, total cloud only), fetched for all sites when a new run appears. A shortlist is
  only needed once there are many more sites (Phase 4).
  - **`m1`:** a member's effective cloud is its own total cloud, `ceff_member = total_member`. Total is never
    below the blocking layers, so this is cautious where thin high cloud dominates, and it is monotone.
  - **`m0`** scaled members by the deterministic runs' `ceff/total` ratio. That made more deterministic cloud
    clear the ensemble (§15.10). A property test now guards this.
- **Clear slot:** `ceff ≤ 30%` (*prior*) and visibility ≥ 1 km.
- **Weights:**
  - With ENS: the members share 0.5 and each deterministic run gets 0.25.
  - Without ENS: each deterministic run gets 0.5.
- **Climatological sky members:**
  - The site's historical hourly cloud trajectories for the same night window and season (Open-Meteo
    historical, N = 30).
  - Weight λ_sky(L): 0.05 (≤ 12 h), 0.15 (≤ 48 h), 0.30 (≤ 72 h). *Priors*. Cloud keeps skill longer
    than activity at short range.
- **Disputed slot:** the deterministic runs differ by > 40 points in `ceff`. This lowers confidence
  (§9) and feeds "What could go wrong".
- **Ensemble vs deterministic (`m1`):**
  - Over the dark slots after arrival, compare the share of clear slots in the ensemble with the deterministic
    runs. Both are judged on *total* cloud, like for like, because the ensemble has nothing else.
  - A gap above 0.4 (*prior*) lowers the sky-agreement factor by one level and adds a "What could go wrong" line
    saying which side is cloudier.
  - It never changes p. Missing values are left out and never counted as agreement.
- **Activity disagreement (`m1`):** a GFZ spread above 2 Kp, or SWPC more than 1 Kp from the GFZ median at the
  window's middle, adds a "What could go wrong" line. The SWPC gap is the one the activity-agreement factor scores; the spread line counts GFZ members only
  (the factor also includes the nowcast persistence value). Neither line is shown for hindsight or reconstructed activity.

## 7. Component D: darkness, moon, time of night

Computed with `suncalc` 2.x (degrees, ESM). A `null` crossing means "never that dark".

| Darkness | Rule | Effect |
|---|---|---|
| Not dark | sun > −12° | Slot cannot count (a gate) |
| Twilight-dark | −18° < sun ≤ −12° | Counts; twilight term in §4.3 |
| Fully dark | sun ≤ −18° | Counts |

| Moon class (complete partition) | Rule |
|---|---|
| Negligible | moon below the horizon, OR illumination < 25% |
| Bright | illumination > 60% AND altitude > 10° |
| Some | every other case with the moon above the horizon |

The moon only enters through §4.3.

## 8. Combination

### 8.1 Why not multiply probabilities
P(activity) × P(clear) × P(dark) is invalid:
- the inputs are not probabilities;
- darkness is a gate;
- conditions **persist** across slots, so multiplying per-slot chances or taking 1 − Π(1 − p_s)
  overstates "at least one sighting".

### 8.2 Scenario pairing (`pair-v0`)
For site *d* and window *W*:

1. Take every pair (activity scenario *i*, sky scenario *j*), forecast and climatological members
   included, with weight `w_i · w_j`. Space weather and tropospheric cloud are treated as
   independent, which is physically reasonable.
2. A slot *s* is **visible** in pair (i, j) when all three hold:
   - `dark(s)`,
   - `clear_j(s)`,
   - `k_i(block(s)) ≥ kpReq(d, s)`.
3. For each pair:
   - `hit_ij` = 1 if any slot in W is visible.
   - `minutes_ij` = visible slots × 30 × presenceFraction. presenceFraction is 0.5, a *prior* for
     how bursty aurora is within a slot.
4. Compute the summaries:
   - **Sighting chance** `p = Σ w_i w_j hit_ij`.
   - **Expected visible minutes** `EVM = Σ w_i w_j minutes_ij`.
   - **Slot visibility** `v_s` = the weighted share of pairs with *s* visible.

The climatological members carry the lead-time uncertainty, so no shrinkage is applied afterwards.
p and EVM are consistent by construction.

**Cost:**
- Each site has about 71 activity scenarios × ~85 sky scenarios × 72 slots ≈ 435k cheap checks.
- With the ensemble, that is ≈ 100 ms for 300 sites on a phone. To be measured in Phase 1.
- If it is too slow, sample pairs.

### 8.3 Sensitivity range (`range-v0`)
The range shows **how much the answer depends on our unverified priors**. It is not a statistical
confidence interval, and the UI calls it a "plausible range".

- **Recompute p** under the corners of these priors:
  - δ ∈ {0°, 3°};
  - clear threshold ∈ {20%, 40%};
  - λ_act and λ_sky × {0.5, 1.5}.
- **Bounds:**
  - `p_low` = min over the corners minus a sampling margin `1.96·√(p(1−p)/n_eff)`, where
    n_eff = number of forecast activity members (11).
  - `p_high` = max over the corners plus the same margin.
  - Both are clipped to [0, 1].
- **Without climatological members** (Phase 1): the corners use λ_act = 0.5 toward 0, i.e. `p/2`.
  The range is therefore wide, which is the honest state of knowledge.
- **Display:** the point value is rounded to 5%, and the range ends outward to 5%.
- presenceFraction affects only EVM. Its corners {0.3, 0.7} give an EVM range.

## 9. Forecast confidence (separate from the chance)

Each factor scores 0–2:

| Factor | 2 | 1 | 0 |
|---|---|---|---|
| Lead to the window start | ≤ 6 h | ≤ 24 h | > 24 h |
| Activity agreement | GFZ spread ≤ 1 Kp at the window's median slot AND \|SWPC − GFZ median\| ≤ 1 | spread ≤ 2 | otherwise / GFZ missing |
| Sky agreement | no disputed slots in W AND ENS present | ≤ 25% disputed | > 25% disputed |
| Freshness and completeness | all inputs fresh (§11.2) | one aged | any past its soft limit |

- **High:** total ≥ 7 and no factor at 0.
- **Moderate:** total ≥ 4.
- **Low:** otherwise. These caps also force Low:
  - `outside-model-range` (§4.2),
  - GFZ missing (§5.2),
  - no climatological members (§5.3).

The UI always names the weakest factor in plain words. While the method is experimental, "High" is
shown as "High (experimental method)".

## 10. Window, departure, recommendation

### 10.1 Window and timing
- **Arrival:** `A = departure + 1.15 × driveTime + 10 min`. Engines disagreed by up to ~20% in
  testing; the UI labels drive times "approx.".
- **Phase 1 drive time** (no routing yet): `straight-line km × 1.25 / 75 km/h`. Both are *priors*.
  Toronto → Tobermory measured 1.17 detour and ~62–77 km/h effective. The UI labels it "straight-line
  estimate, not a route".
- **Search space:** slots from `A + 15 min` (dark adaptation) to the end of darkness or the user's
  latest-hour preference. Nothing before arrival ever counts.
- **Recommended window:**
  - Take the contiguous runs of slots with `v_s ≥ 0.5 · max v_s`.
  - Pick the run with the largest summed `v_s`, extended to ≥ 30 min.
  - Boundaries fall on the 30-min grid.
  - If a second, separate run exists, the timeline shows it as a "second chance". Windows never
    span a dead middle.
- **Leave by:** `window start − 1.15 × driveTime − 25 min`, and never earlier than the user's
  earliest departure. If the user cannot arrive before the window starts, everything is recomputed
  from their real arrival.

### 10.2 Recommendation states (`policy-v0`)
Decision thresholds, not probabilities. Long drives need stronger evidence through **one** smooth
mechanism. The evaluated chance slides from the point value toward the low end of the range as
drive time *T* (hours) grows:

`p_eval = p − min(T / 6, 1) · (p − p_low)`

There is no cliff at any drive length. Lead time is already in the climatological weights, and drive
time is in `p_eval`. There is no third penalty.

| State | Rule |
|---|---|
| **Can't tell yet** | A required input is missing or past its hard limit, OR the window is in the Beyond regime |
| **Not worth the trip** | None of the rows below apply |
| **Conditions developing** | Not Possible, AND (≥ 20% of the activity forecast weight reaches `kpReq` in a dark slot within the user's horizon, OR an official SWPC watch ≥ G1 covers the night) |
| **Possible** | `p_eval ≥ 0.10` AND EVM ≥ 10 min |
| **Promising** | `p_eval ≥ 0.20` AND window ≥ 30 min AND EVM ≥ 20 min |
| **Strong** | `p_eval ≥ 0.35` AND window ≥ 45 min AND EVM ≥ 35 min AND confidence ≥ Moderate (requires `kpReq-v1`, §4.4) |
| **Exceptional** | `p_eval ≥ 0.55` AND window ≥ 60 min AND EVM ≥ 60 min AND confidence High (requires `kpReq-v1`) |

Each state is the highest row whose rule holds. Caps (§4.2, §5.2) apply afterwards.

**Experimental chances never justify a long drive on their own** (owner decision, 2026-11-29):
- For T > 2 h, **Promising** also needs confidence ≥ Moderate.
- For T > 4 h, Promising also needs lead ≤ 12 h. Otherwise the state is capped at Possible, with the
  reason "Long drive: the evidence this far ahead is not strong enough".
- Every briefing for T > 2 h shows "Experimental estimate. Check again before you leave."

**Strong and Exceptional are disabled in `m0`** (`enabledStates` in the config). A site that would
qualify is shown as Promising, with the reason "Higher ratings are switched off until the visibility
model is upgraded".

**Reachability is published, not hidden.** Phase 1 generates a table of the best state each
(drive time, lead) can reach under the current priors when every input agrees perfectly. Unit tests
enforce two invariants:
- Promising must be reachable for every T ≤ 6 h at lead ≤ 12 h.
- Strong must be reachable for T ≤ 4 h at lead ≤ 12 h.

**Exceptional is intentionally impossible when the lead exceeds 6 h** (it requires High
confidence). So it is never shown at departure for drives over about 5 h: you cannot know that far
ahead. The briefing says this plainly.

**Ranking** within a state: by `EVM / (T + 1)` (worth-it per hour of driving), then by `p_eval`. It
is a ranking key, never shown as a probability. One-slot flickers are held down by the EVM and
window rules.

### 10.3 Alerts
An alert fires when the best opportunity in range meets **all** of:
- state ≥ the user's minimum state,
- `p_eval` ≥ the user's % threshold (if set),
- window ≥ the user's minimum,
- confidence ≥ Moderate when T > 2 h,
- fresh inputs.

**Hysteresis** per (device, night):
- **Upgrade:** only when the state exceeds the **highest state already alerted** that night.
- **% threshold:** must exceed the threshold by 5 points to fire, and must fall 5 points below it
  to count as dropped.
- **Cancel:** one cancel per alert, sent when the state falls below the user's minimum on two
  consecutive evaluations.
- **Cap:** at most 3 notifications per device per night, cancels included.

#### 10.3.1 As built: activity-only alerts (policy `alerts-a1`, Phase 5)
The rule above needs the full engine on the server, which Workers Free cannot run (TECHNICAL_ARCHITECTURE §8,
Phase 5 revision). Until it can, alerts follow `alerts-a1`. It watches **activity only** and translates the rule
above to Kp.

- **Threshold:** the device's `kpThreshold`, computed on the phone (the lowest `kpReq` at magnetic midnight among sites
  within the user's max drive). The server never learns where the user is.
- **Tonight's value `V`:** two parts, and `V` is the larger one that is usable.
  - Forecast: the largest SWPC predicted Kp over the 3-hour blocks that overlap what is left of tonight's dark hours
    (21:00–05:00 America/Toronto). Missing blocks of the current UTC day are filled from the same issue of the 3-day
    text, under the builder's matching rule.
  - Observed: during the dark hours only, the latest observed or estimated Kp whose block started within 6 hours. An
    estimated value (SWPC's provisional current block) is called an "SWPC estimate" in the notification, never observed.
  - Evaluated from noon local time until 05:00. The night key is the local evening date.
- **Freshness (§11.2):** the forecast counts only if issued within 24 h (or retrieved within 24 h when no issue time
  is stated). The observation counts only from a feed fetched within 30 min. Without a usable part, `V` is empty and
  nothing fires, not even an eased-off notice.
- **Margin:** the 5-point margin becomes one Kp third (0.33).
  - Fire when `V ≥ kpThreshold + 0.33`.
  - Count as dropped when `V < kpThreshold − 0.33`.
- **Upgrade:** after an alert, fire again only when `V` reaches the next Kp third above the highest level already
  alerted that night.
- **Eased off (the cancel):** one notice per alert, once two consecutive ticks have `V` below `kpThreshold − 0.33`.
  The previous tick's value is the one the server recorded for the same night.
- **Quiet hours** (the user's own time zone) suppress everything. An alert still due after they end is sent then.
- **Cap:** the user's nightly cap (1–3), eased-off notices included. The cap resets with the night key.
- **Wording:** every notification says it is about activity only. The main one reads "Activity is forecast to reach
  your threshold tonight. Open Aurora to check clouds." An observed trigger reads "Activity has reached your
  threshold"; an estimated one reads "SWPC estimates activity has reached your threshold." Clouds, darkness and the
  moon are judged by the app when it opens.
- **Not covered by `alerts-a1`:** state, `p_eval`, window length and confidence. They need the engine. An alert can
  therefore arrive on a clouded-out night, and the wording says so.

### 10.4 Expedition re-evaluation and reroute
- **Re-evaluation:** every 10 min, using the current position (raw GPS stays on the device; routing
  uses the cell).
- **Deterioration notice:** the state drops ≥ 1 level, or the window falls below the user's minimum.
- **Reroute suggestion** only if the alternative:
  - is reachable before its window starts;
  - has confidence ≥ the current destination's;
  - has `p_eval(alt) ≥ p_eval(current)`;
  - **and** either `p_low(alt) > p(current)` or `EVM(alt) ≥ EVM(current) + 30 min`;
  - and adds ≤ 50% of the remaining drive.

At most 2 reroute suggestions per trip, and the total added driving stays ≤ 50% of the original
drive.

## 11. Provenance and freshness

### 11.1 Attached to every evaluation
`{methodVersion, methodStatus, components: [{name, provider, product, url, retrievedAt, issuedAt,
validFrom, validTo, model, freshness}], site: {id, lat, lon, mlat, horizonDeg, skyClass, flags},
window, arrival, lead, p, pLow, pHigh, pEval, evm, evmRange, confidence + factors, state, caps,
policyVersion}`. It drives "Why this destination?", "Sources", and the forecast log.

### 11.2 Freshness limits
| Input | Soft (marked "aging") | Hard (unusable) |
|---|---|---|
| L1 solar wind / Hp30 nowcast / OVATION | 10 min | 30 min |
| GFZ ensemble | 4 h | 12 h |
| SWPC Kp forecast | 6 h | 24 h |
| Cloud model run (by run time) | 9 h | 18 h |
| Forecast bundle on the device | 30 min since fetch | 3 h since fetch |

Past a hard limit, the dependent outputs become **Can't tell yet**, never a stale number.

## 12. Verification and calibration plan

### 12.1 Logging
- **Systematic sample:** every forecast site × standard windows (21:00–00:00, 00:00–03:00 local) ×
  leads {1, 3, 6, 12, 24, 48 h}, with the full §11.1 record.
  - **Implementation (`m1`):** `scripts/log/`. A GitHub Actions job fetches the deployed snapshots and runs the
    same engine site-only, with no user and no location. It appends compact JSONL to the `forecast-log` branch.
  - Each record carries the component shares §12.2 verifies: the activity forecast weight reaching `kpReq`,
    and the sky forecast weight with a clear slot, over the window's dark slots.
  - Live bundles cover 36 h, so the 48 h records are Can't tell for now.
  - This is the **primary verification set**. It is unbiased by which sites users see.
  - The "shown/alerted" log is the best of many sites (a winner's curse). It is kept for diagnosing
    the UX, **not** for calibration.
- **Expedition cohort:** every started expedition is asked for an outcome on arrival and again the
  next day: eye yes/no, camera yes/no/not tried, sky clear/partly/clouded.
  - This cohort is the denominator for end-to-end verification.
  - The **response rate is reported** next to every result.
  - Unsolicited reports are kept, but never verified on alone.

### 12.2 Verification by component
| Component | Truth | Metric | Needs users? |
|---|---|---|---|
| Activity: weight reaching `kpReq` in W | GFZ definitive Kp (CC BY 4.0) | Brier, BSS vs climatology and persistence, reliability by lead bin, CRPS of the ensemble | **No** |
| Sky: clear in W | Open-Meteo historical / ERA5 (later GOES clear-sky mask) | Brier, reliability by lead bin and season | **No** |
| `kpReq` model | Outcome reports (expedition cohort; Aurorasaurus if permitted) | Logistic fit of seen vs (mlat − view latitude) | Yes |
| End-to-end P(E), eye only | Expedition cohort | Brier, log loss, reliability diagram, ROC AUC | Yes |

- **Implementation (`m1`):** `packages/verification` (pure scoring) and `scripts/verify/` (truth and the nightly
  report, `.github/workflows/verify.yml`). Details in `scripts/verify/README.md`.
  - Activity outcome: observed GFZ Kp of the slot's 3-h block ≥ the slot's `kpReq`, in any dark slot of the window.
    Only status `def` is definitive; `pre`/`now` values form a provisional stream that never feeds the switch.
  - Sky outcome: an ERA5 hour (Open-Meteo archive) with the engine's own effective cloud, max(low, mid, 0.5·high),
    ≤ `clearCeffMax`, in any dark slot. ERA5 has no visibility, so the visibility part of "clear" is **not verified**.
  - Darkness: schema-2 log records carry the engine's per-slot `dark` flag; schema-1 records infer it from `kpReq`.
  - Truth is cached as add-only files under `truth/` on the `forecast-log` branch; reports go to `reports/<date>/`.

### 12.3 Calibration
- **Method:** isotonic regression, or Platt scaling on logit(p) with lead time as a covariate, fit
  per lead bin (0–6, 6–24, 24–72 h).
- **Validation:**
  - Temporal: fit on earlier seasons, test on later ones.
  - Geographic: leave one region out.
  - **Uncertainty:** a block bootstrap **by night**. Evaluations on the same night share one storm
    and are not independent.
- **Pre-registered switch to "Calibrated"**, per component, lead bin and region. All of:
  - ≥ 30 **independent event nights**, and ≥ 300 evaluations;
  - BSS > 0 with its 95% CI excluding 0;
  - reliability slope 95% CI **inside [0.7, 1.3]** and intercept CI including 0.

  This is a precision requirement, so a wide interval from little data cannot pass. Until then the
  label stays **Experimental**.

### 12.4 Things we will not do
Fabricate outcomes, train on synthetic sightings, count camera sightings as naked-eye, treat a
missing report as a negative, or calibrate on the shown/alerted log.

## 13. Known limitations of `m1`
- `kpReq-v0` rests on NOAA's coarse table plus priors. It is the weakest link (§4.4); the published
  boundary model tried in Phase 3 was worse.
- Ensemble members count thin high cloud as blocking (total cloud only), so the ensemble is cautious on
  cirrus nights (§6).
- MLT is within about ±0.3 h of AACGM-v2 (§4.3).
- Kp is 3-hourly, so timing within a block is unresolved. presenceFraction, cloud weights, the λ
  values and all penalties are priors.
- Trees, terrain, local fog and snow-enhanced sky glow are not modelled. Light pollution is
  underestimated under LED lighting.
- STEVE and SAR arcs are not represented.
- Kp truth differs between NOAA and GFZ. Verification uses GFZ, and thresholds record their source.
- SWPC endpoints changed several times in 2026. Adapters validate schemas and fail into Can't tell.

## 14. Open questions (owned by the user)
1. Before calibration, show a % at all? (a) range + Experimental (default here); (b) no %, only
   state, components and "x of 10 activity runs"; (c) one % labelled uncalibrated.
2. A raw % alert threshold such as 85% will effectively **never fire** under honest priors: with
   climatological members it is impossible beyond ~6 h lead. The default alert rule is state-based
   ("Strong or better"). Should the % option exist at all?
3. Is Aurora non-commercial? Open-Meteo's free tier and the Falchi atlas require it.
4. Ask Aurorasaurus for their historical reports (the biggest available accuracy upgrade)?

## 15. Implementation clarifications (`m0`, Phase 1)
Where the text above was ambiguous, the engine takes the conservative reading below. These readings
are now part of the spec.
1. **Exceptional needs a lead ≤ 6 h explicitly** (`exceptional.maxLeadH`). §9 alone would allow
   High confidence at a 12-h lead.
2. **Lead time:**
   - λ and the regime use the lead to the **first dark slot after arrival + 15 min** (the start of
     W). Using the recommended window broke monotonicity: more cloud could move the window into a
     smaller-λ bucket.
   - The confidence lead factor and the long-drive lead check use the recommended window start,
     which is later and so more conservative.
3. **Freshness factor:** 2 = all fresh, 1 = exactly one input aging, 0 = two or more aging. A stale
   input is dropped and counts as aging. Required inputs past the hard limit → Can't tell.
4. **Nowcast persistence** compares the latest Hp30 with `kpReq` (the §5.1 exception to §5.2).
   Without GFZ, the nowcast weights are persistence 0.5 and SWPC 0.5.
5. **The bundle's own hard limit** (3 h) applies to `live` bundles only. Recorded and replay bundles
   are judged per input against the reference time, and the UI labels them as not live.
6. **T for `p_eval` and the long-drive rule** is the estimated drive time without the 1.15 margin.
   The margin applies only to arrival and leave-by times.
7. **Observed scenarios** (replays) are used only when no forecast members exist for that
   component. They cap confidence at Low and always add a risk item.
8. **The no-climatology cap** (confidence Low) applies when either the activity or the sky
   climatology is missing. The "p/2" range variant applies to activity.
9. **Nulls:** a null Kp or cloud value counts as "not reaching" or "not clear". A scenario with no
   usable values in the evaluated slots, or with missing provenance, is dropped.
10. **Fixed in `m1`:** the `m0` ENS scaling heuristic (§6) was not monotone in the deterministic total
    cloud. Members now use their own total cloud.
11. **No historical baseline, far ahead:** if climatology is missing for either component and the
    recommended window starts more than 24 h ahead, the state is capped at **Possible**. Without
    climatological members, lead time has no other effect on the chance.
12. **Nowcast persistence** applies only to slots before now + 45 min. Later slots use the
    short-range weights, with each trajectory kept whole.
13. **Upside uncertainty:** a site that would be Not worth the trip but has `pHigh ≥ 0.25` and a high
    EVM ≥ 10 min is shown as **Conditions developing**, with the reason "Could be much better than
    the central estimate — the estimate depends on unverified assumptions". We do not call a trip
    "not worth it" when our own unverified priors could put it well above that.
14. **Access-aware ranking** (owner requirement). Access never changes p or the forecast state. It
    decides eligibility and order:
    - **Tiers:** verified night access > public parking, hours unknown / unknown / check park rules
      > permit required > posted hours closed at night.
    - **Closed-at-night sites** stay listed with their forecast, but they are never the best
      recommendation, never drive the Opportunity state, and are labelled "not recommended".
    - **Permit-required sites** can be the best only when no open site has an equal or better state.
    - **Unconfirmed access** always carries "check before you go".

## Changelog
- **rev 3.1, alert policy `alerts-a1` (2026-12-03):** Phase 5. Activity-only server alerts (§10.3.1). The §10.3 rule
  translated to Kp: a margin of one Kp third, upgrade above the highest alerted level, one eased-off notice after two
  low ticks, the nightly cap including eased-off notices, and stale data never firing. Method `m1` is unchanged.
- **rev 3, method `m1` (2026-12-01):** Phase 3.
  - Per-site AACGM magnetic local time (§4.3).
  - `kpReq-v1` (Starkov) tried and rejected, with records in `docs/research/` (§4.4). Strong and Exceptional
    stay disabled.
  - Monotone ensemble rule (§6, §15.10).
  - Ensemble-vs-deterministic and activity disagreement in confidence and "What could go wrong" (§6).
  - The systematic forecast log with component shares (§12.1).
- **rev 2.1 (2026-11-29):** Phase 1 additions:
  - the long-drive rule and disabled states (owner decision);
  - unknown light pollution;
  - MLT approximation;
  - straight-line drive time;
  - §15 implementation clarifications.
- **rev 2 (2026-11-29):** after independent review.
  - Post-hoc shrinkage replaced by climatological scenarios in the same pairing (fixes the
    inconsistent baseline).
  - The range rebuilt so it widens with uncertainty; presenceFraction removed from p.
  - One sky-penalty function with stacking and a cap; complete moon classes.
  - The `kpReq` table extended and clamped, with an MLT term.
  - Threshold test on 3-h Kp, not Hp30.
  - GFZ-missing cap.
  - One smooth drive-time mechanism replacing three stacked penalties, plus reachability invariants.
  - Window = the best high-visibility run (no dead middle).
  - Alert and reroute hysteresis gaps closed.
  - Calibration: independent nights, block bootstrap, slope band, expedition-cohort denominator,
    systematic sample as the primary set.
- **rev 1 (2026-11-29):** first draft.
