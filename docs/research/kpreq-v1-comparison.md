# `kpReq-v1` comparison and decision (Phase 3, 2026-12-01)

**Decision (owner, 2026-12-01): keep `kpReq-v0`, now with per-site magnetic local time.**
- The published Starkov boundary model is rejected as a replacement.
- "Strong" and "Exceptional" stay disabled.
- The next real upgrade needs outcome data: Aurorasaurus reports (methodology §14 Q4) or the expedition cohort
  (§12.1). With that, δ and the penalties can be fitted as §4.4 planned.

Sources and coefficients: [kpreq-v1-sources.md](kpreq-v1-sources.md).

## What was compared
- **v0:**
  - NOAA "seen as low as" table (Kp 6–9 → 55/50/45/40°), with the 2°/Kp prior below Kp 6;
  - plus the typicality offset δ = 1.5°.
- **v1, oval:**
  - Starkov (1994) equatorward boundary of the auroral oval, via Sigernes et al. 2011's tables;
  - with the Kp→AL cubic;
  - most equatorward point over MLT 21–03;
  - minus the viewing reach for aurora with a 110 km lower border at the site's horizon elevation: 6.68° at
    5°, 7.98° at 3°.
- **v1, diffuse:** the same, with the equatorward boundary of the diffuse aurora.

All latitudes are AACGM-v2 at 110 km. No sky penalties are included: these are base values only.

### Visible-limit latitude by Kp (5° horizon)
| Kp | v0 | v1 oval | v1 diffuse |
|---|---|---|---|
| 3 | 62.5 | 57.0 | 54.3 |
| 5 | 58.5 | 54.7 | 50.4 |
| 6 | 56.5 | 53.8 | 48.7 |
| 7 | 51.5 | 53.1 | 47.4 |
| 8 | 46.5 | 52.7 | 46.6 |
| 9 | 41.5 | 52.6 | 46.4 |

### Kp needed at a sample of the 31 seed sites
| Site (mlat, horizon) | v0 | v1 oval | v1 diffuse |
|---|---|---|---|
| Pinery Provincial Park (52.3°, 5°) | 6.8 | **never** | 4.0 |
| Sandbanks Provincial Park (52.4°, 5°) | 6.8 | **never** | 4.0 |
| Port Perry (52.8°, 5°) | 6.7 | 7.5 | 3.8 |
| Sibbald Point (53.1°, 3°) | 6.7 | 5.3 | 3.0 |
| Torrance Barrens (53.7°, 5°) | 6.6 | 6.1 | 3.3 |
| Algonquin, Lake of Two Rivers (54.2°, 5°) | 6.5 | 5.5 | 3.1 |
| Killarney (54.9°, 3°) | 6.3 | 3.7 | 2.0 |
| Temagami (55.8°, 5°) | 6.1 | 4.1 | 2.2 |

## Why v1 was rejected
1. **It saturates.** Starkov's Kp→AL cubic peaks at Kp ≈ 8.8, so the boundary stops moving equatorward:
   - v1 oval places the visible limit at 52.6° even at Kp 9;
   - so the two southernmost sites can never see aurora;
   - on 10–11 May 2024 (Kp 9) aurora was seen overhead across southern Ontario and much farther south.

   This fails exactly the storms that Strong and Exceptional are for.
2. **The diffuse variant is far too optimistic:** naked-eye aurora at Kp 4 from Pinery or Sandbanks. The
   literature describes diffuse aurora as faint and often sub-visual (sources §9).
3. **Statistical, not storm-time.** The boundaries are IGY all-sky 75%-occurrence statistics. The paper's "Kp ≤ 7"
   statement is agreement between two models, not a check against observations (sources §3).
4. **Not fully verified.** Two cells of the oval table disagree between sources, by up to 1.8° at Kp 7.
   Starkov's original was not obtained.
5. **Very sensitive to horizon elevation.** A 3° vs 5° horizon moves the oval result by up to 1.5 Kp. Our
   horizons are defaults, not surveys, and tree lines are unknown.

## What it does suggest (not acted on)
- At moderate activity, v1 oval is more optimistic than v0 for northern and open-horizon sites: Killarney needs
  Kp 3.7 vs 6.3. If outcome data confirm northern sites see aurora at Kp 4–5, v0's 2°/Kp prior below Kp 6 is
  the part to revisit.
- Case et al. 2016 view line: 8° equatorward of OVATION Prime's 18% visible-aurora boundary, "the most
  optimistic values". It is consistent with the geometry (7.65 ± 2.06° fitted vs 6.7–8.0° computed). It could
  serve a nowcast cross-check later. It is not a Kp-based forecast model.

## How the numbers were made
- From the coefficient tables in kpreq-v1-sources.md §4, with Eq. (1)–(3) of Sigernes et al. 2011.
- Reach: `θ = arccos(R·cos e / (R + h)) − e`, with R = 6371.2 km and h = 110 km.
- Site mlat and horizon come from `data/sites/seed-sites.json`.
- The calculation was a throwaway Node script, not kept in the repo. The full 31-site table it printed is
  reproducible from these formulas.
