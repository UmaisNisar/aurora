# Sources for `kpReq-v1`: auroral boundary model, view line, viewing geometry

Research note for FORECASTING_METHODOLOGY §4.4 (planned replacement for `kpReq-v0`). Scope: the
published numbers only. No code was written.

**How this was checked (2026-12-01).** The SWSC site (`swsc-journal.org`) answers direct requests
with HTTP 403 and a captcha page. So Sigernes et al. (2011) was read from Wayback Machine copies of
the publisher's own HTML and PDF (URLs in §2). Tables were taken from the HTML table markup, which
gives exact cell values, and compared with the PDF. Other PDFs were read with `pdftotext` and
`pypdf`. A throwaway Python script (kept outside the repo) did the cell-by-cell comparison and the
reproduction. **Figure-read** and **garbled-text** values are marked as such.

---

## 1. Key findings

1. **Right paper:** Sigernes, Dyrland, Brekke, Chernouss, Lorentzen, Oksavik & Deehr (2011), "Two
   methods to forecast auroral displays", J. Space Weather Space Clim. 1, A03,
   doi:10.1051/swsc/2011003. Both candidate URLs point to it (authors checked against Crossref).
2. **The Kp → AL conversion and the boundary formula are verified.** The values agree across the
   paper, a second paper by the same group, a thesis and two code bases.
3. **The coefficient tables are only partly verified.** Four transcriptions were compared cell by
   cell, 84 cells each. Starkov's original (1994, Russian) was **not** obtained.
   - **Diffuse-aurora boundary (28 cells) and poleward boundary (28 cells):** all sources agree.
     The only exception is an obvious typo in one source.
   - **Equatorward boundary of the oval: NOT verified.** Two cells are disputed, 2 sources against
     1 in each case (§5). At Kp ≤ 5 on the nightside they move the boundary by up to 0.45 deg. At
     Kp 7, MLT 00, they move it by up to 1.8 deg.
4. **Reproduction:** an implementation of the Sigernes et al. table matches a published plot of
   the same model (Breedveld 2020) to within 0.26 deg. The plot was pixel-read. Sigernes et al.
   quote no latitudes, so the paper itself gives nothing to compare against.
5. **Case et al. (2016):** the view line is `phi_EB ± 8 deg`. `phi_EB` is the most equatorward
   latitude where the SWPC "probability of visible aurora" is ≥ 18%. The authors say to treat it as
   "the most optimistic values".
6. **Geometry:** aurora with its lower border at 100–110 km, seen at 3 / 5 / 10 deg elevation, is
   7.5–8.0 / 6.3–6.7 / 4.2–4.5 deg of latitude from the observer.
7. **Which boundary to use:** the literature describes diffuse aurora as faint and "just visible"
   to the naked eye, or hard to see from the ground. The discrete-oval equatorward boundary is the
   naked-eye-relevant one. The diffuse boundary is an optimistic outer bound.

## 2. Sources

| ID | Source | URL | How read | Independent of S1? |
|---|---|---|---|---|
| S1 | Sigernes et al. 2011, JSWSC 1 A03 | https://www.swsc-journal.org/articles/swsc/full_html/2011/01/swsc110021/swsc110021.html (same paper: https://www.swsc-journal.org/10.1051/swsc/2011003); read via http://web.archive.org/web/20261028111353/https://www.swsc-journal.org/articles/swsc/full_html/2011/01/swsc110021/swsc110021.html and http://web.archive.org/web/20261028111400/https://www.swsc-journal.org/articles/swsc/pdf/2011/01/swsc110021.pdf; Table 1 via http://web.archive.org/web/20250909091756/https://www.swsc-journal.org/articles/swsc/full_html/2011/01/swsc110021/T1.html | HTML tables (exact) + PDF | — |
| S2 | Sigernes et al. 2011, "Real time aurora oval forecasting – SvalTrackII", Opt. Pura Apl. 44(4) 599–603 | https://folk.uib.no/st07350/papers/sigernes2011OPA599.pdf | `pypdf` text (clean); `pdftotext -layout` scrambles the table | No: same first author |
| S3 | Evdokimova & Petrukovich 2020, Ann. Geophys. 38, 109–121, Appendix A, Table A1 (p. 120) | https://angeo.copernicus.org/articles/38/109/2020/angeo-38-109-2020.pdf ; preprint https://angeo.copernicus.org/preprints/angeo-2019-96/angeo-2019-96.pdf (p. 17) | `pypdf` text | Probably yes: Moscow group, cites the Russian original (pp. 80–86), different column order, decimal commas in the preprint |
| S4 | `ocbpy` (Burrell et al., doi:10.5281/zenodo.1179230), `starkov_coefficient_values` | https://github.com/aburrell/ocbpy/blob/main/ocbpy/boundaries/models.py | Source code | Probably yes: cites the English translation (34(3) 331–336), not S1 |
| S5 | Breedveld 2020, MSc thesis, UiT/UNIS | https://aurora.unis.no/doc/Master_thesis_Mikkel.pdf | `pypdf`; figure images extracted from PDF p. 43 | No: UNIS, and its plots match S1 |
| S6 | Sigernes et al. 2012, "A Simple Auroral Forecaster" (seminar slides) | https://aurora.unis.no/doc/Sigernes_Ovals_OSLO.pdf | `pdftotext` | No (no coefficient table) |
| S7 | `fuvpy` coefficient files | https://github.com/aohma/fuvpy/tree/main/fuvpy/data (`ovalcoeffs_starkov1994_pb`, `_eb`) | Raw files | No: says it was taken from S1 |
| C1 | Case, MacDonald & Viereck 2016, Space Weather 14, 198–209, doi:10.1002/2015SW001320 | Accepted manuscript https://eprints.lancs.ac.uk/id/eprint/78236/1/viewable_aurora_extent_final.pdf ; version of record via http://web.archive.org/web/20250405001205/https://agupubs.onlinelibrary.wiley.com/doi/full/10.1002/2015SW001320 | Both read; the key sentences are the same in both | — |
| D1 | Troyer et al. 2021, JGR Space Physics 126, e2020JA028805 (accepted manuscript) | https://arxiv.org/pdf/2105.05118 | `pdftotext` | — |

## 3. Model formulas (S1 §2.1, p. A03-p2)

- **Eq. (1):** `AL = c0 + c1·Kp + c2·Kp² + c3·Kp³`, in nT, from Starkov (1994b). **S1 Table 1
  (p. A03-p2):** `c0 = 18, c1 = −12.3, c2 = 27.2, c3 = −2.0`. S2 Eq. (1) prints
  `AL = 18 − 12.3Kp + 27.2Kp² − 2Kp³`. S5 (PDF p. 41), S6 and S7 give the same values.
- **Eq. (2):** `theta_m = A0m + A1m cos[15(t + a1m)] + A2m cos[15(2t + a2m)] + A3m cos[15(3t + a3m)]`.
  Its terms:
  - `theta` is the **corrected geomagnetic colatitude** in degrees, so latitude = 90 − theta.
  - The amplitudes `A` are in **degrees of latitude**.
  - The phases `alpha` are in **decimal hours**.
  - The factor 15 converts hours to degrees (15 deg per h).
  - `m` = 0 is the poleward boundary of the oval, 1 the equatorward boundary of the oval, and 2
    the equatorward boundary of the diffuse aurora.

  S1 just says "t is local time". S3 says "magnetic local time in hours", S4 takes `mlt`, and the S5
  plots use MLT.
- **Eq. (3):** `A_im or alpha_im = b0m + b1m·log10|AL| + b2m·log10²|AL| + b3m·log10³|AL|`, where
  `log10²` means `(log10|AL|)²`. All three boundaries use this form.
- **Sign quirk (our observation).** With the published signs, Eq. (1) gives a *positive* AL, for
  example 171.9 nT at Kp 3. Physically AL is negative. This does no harm, because Eq. (3) uses
  |AL|.
- **Saturation (our observation).** The cubic peaks at Kp ≈ 8.83 (|AL| ≈ 653 nT). It is
  non-monotonic above that: Kp 9 gives 652.5. So the boundaries stop moving at about Kp 8.5–9.
  Values: Kp 0 → 18.0, 3 → 171.9, 5 → 386.5, 7 → 578.7, 8 → 636.4.
- **Validity.** "The equatorward border of the diffuse aurora is well defined by both methods on
  the nightside for Kp ≤ 7" (S1 abstract p. A03-p1, repeated on p. A03-p5). This is **agreement
  between two models**: Starkov and Zhang & Paxton overlap by more than 80% for Kp ≤ 7 (Table 3,
  p. A03-p4: 83% at Kp 7, 68% at Kp 8, 62% at Kp 9). It is not a validation against
  observations. S1 also says the ovals come from the IGY all-sky "75% occurrence probability"
  boundaries (p. A03-p1). They are statistical boundaries, not an instantaneous edge.
- **Mapping to geography.** S1 maps the ovals to geography with a centred-dipole pole
  (82.42° N, −82.86° E). We would use AACGM-v2 instead. S1 does not discuss whether CGM in
  Starkov's time is equivalent to AACGM-v2.

## 4. Coefficient tables (S1 Appendix A, p. A03-p6)

Table caption: "Expansion coefficients for auroral boundaries by Starkov (1994a) used in
equation (3)". Units: A in deg, alpha in h. The values are copied exactly from the S1 HTML table.
Cells marked † are disputed (§5).

**m = 0, poleward boundary of the auroral oval**

| | A0 | A1 | A2 | A3 | alpha1 | alpha2 | alpha3 |
|---|---|---|---|---|---|---|---|
| b0 | −0.07 | −10.06 | −4.44 | −3.77 | −6.61 | 6.37 | −4.48 |
| b1 | 24.54 | 19.83 | 7.47 | 7.90 | 10.17 | −1.10 | 10.16 |
| b2 | −12.53 | −9.33 | −3.01 | −4.73 | −5.80 | 0.34 | −5.87 |
| b3 | 2.15 | 1.24 | 0.25 | 0.91 | 1.19 | −0.38 | 0.98 |

**m = 1, equatorward boundary of the auroral oval**

| | A0 | A1 | A2 | A3 | alpha1 | alpha2 | alpha3 |
|---|---|---|---|---|---|---|---|
| b0 | 1.61 † | −9.59 | −12.07 | −6.56 | −2.22 | −23.98 | −20.07 |
| b1 | 23.21 | 17.78 | 17.49 | 11.44 | 1.50 | 42.79 | 36.67 |
| b2 | −10.97 | −7.20 | −7.96 | −6.73 | −0.58 | −26.96 | −24.20 † |
| b3 | 2.03 | 0.96 | 1.15 | 1.31 | 0.08 | 5.56 | 5.11 |

**m = 2, equatorward boundary of the diffuse aurora**

| | A0 | A1 | A2 | A3 | alpha1 | alpha2 | alpha3 |
|---|---|---|---|---|---|---|---|
| b0 | 3.44 | −2.41 | −0.74 | −2.12 | −1.68 | 8.69 | 8.61 |
| b1 | 29.77 | 7.89 | 3.94 | 3.24 | −2.48 | −20.73 | −5.34 |
| b2 | −16.38 | −4.32 | −3.09 | −1.67 | 1.58 | 13.03 | −1.36 |
| b3 | 3.35 | 0.87 | 0.72 | 0.31 | −0.28 | −2.14 | 0.76 |

## 5. Cross-check: every disagreement

Each of S2, S3 and S4 was compared with S1, 84 cells per source. S3 orders its columns
A0 A1 a1 A2 a2 A3 a3 and was reordered before comparing.

| Cell | S1 | S2 (OPA) | S3 (Evdokimova) | S4 (ocbpy) | Note |
|---|---|---|---|---|---|
| m=1, A0, b0 | 1.61 | 1.61 | 1.61 | **1.16** | Digits transposed. S7 also has 1.61, but S7 copied S1. |
| m=1, alpha3, b2 | −24.20 | −24.20 | **−20.24** | −24.20 | Digit pairs swapped. S3's preprint and final version both print −20.24 / −20,24. |
| m=0, A2, b0 | −4.44 | "-4-44" | −4.44 | −4.44 | Typo in S2, reads as −4.44. Not a real conflict. |

All other cells agree digit for digit, including all of m = 2.

**Not resolved.** It needs Starkov (1994a): Geomagn. Aeron. 34(3) 331–336 in English, or
pp. 80–86 in Russian. Neither was found online. Weak evidence favours S1's −24.20:
- With −24.20, alpha3 stays between −2 and +4.3 h for Kp 3–7. With −20.24 it runs from 17.8 to
  34.5 h.
- With −24.20, the Kp 7–9 boundary is farthest equatorward at about MLT 23. With −20.24 the
  minimum moves to about MLT 03.

These are shape arguments, not proof. Effect on our use (equatorward boundary latitude in CGM,
deg):

| Kp | MLT | S1 values | with A0 b0 = 1.16 | with alpha3 b2 = −20.24 |
|---|---|---|---|---|
| 3 | 00 / 22 | 63.77 / 65.05 | 64.22 / 65.50 | 63.78 / 65.06 |
| 5 | 00 / 22 | 61.40 / 62.99 | 61.85 / 63.44 | 61.67 / 62.65 |
| 7 | 00 / 22 | 59.94 / 60.69 | 60.39 / 61.14 | 61.70 / 61.36 |

## 6. Reproduction check

Computed from §3 and §4 (S1 values). Latitude = 90 − theta, in CGM degrees.

| Kp | \|AL\| nT | MLT | Oval equatorward | Diffuse equatorward | Oval poleward |
|---|---|---|---|---|---|
| 3 | 171.9 | 00 | 63.77 | 61.14 | 71.89 |
| 3 | 171.9 | 22 | 65.05 | 62.56 | 72.45 |
| 5 | 386.5 | 00 | 61.40 | 57.10 | 73.12 |
| 5 | 386.5 | 22 | 62.99 | 58.40 | 73.35 |
| 7 | 578.7 | 00 | 59.94 | 54.10 | 73.01 |
| 7 | 578.7 | 22 | 60.69 | 55.25 | 73.04 |

**What we compared against:**
- **S1 itself:** it states no boundary latitudes. Its Fig. 2 is a rendered globe and cannot be read
  for latitude.
- **S5's plot (figure-read).** S5 has a 7-panel plot titled "Feldstein Auroral Oval Boundaries"
  (PDF p. 43; CGM latitude against MLT for Kp 0, 1, 2, 3, 5, 7, 9). We extracted the embedded PNG
  and calibrated each panel from its 90/80/70/60/50 gridlines (about 4.9 px per deg) and its MLT
  0/10/20 gridlines (7.75 px per h). We then measured the curve centres at MLT 1, 2, 22 and 23.
  MLT 00 sits under the axis line and could not be read.
- **Result:** all 28 equatorward-boundary readings and all readable diffuse readings match our
  values within **0.26 deg**, which is about 1 px. Examples:
  - Kp 5, MLT 22: figure 62.99 / 58.35, model 62.99 / 58.40.
  - Kp 7, MLT 22: figure 60.62 / 55.15, model 60.69 / 55.25.
  - Kp 3, MLT 1: figure 63.64 / 61.18, model 63.64 / 61.02.
- **What this proves:** our reading of Eqs. (1)–(3) matches UNIS's implementation, including
  MLT as t, colatitude, and phases in hours times 15 deg. The 1.16 variant would sit about
  0.45 deg off in every panel. The −20.24 variant would give 61.36 at Kp 7, MLT 22. S5 is UNIS
  work, so this does **not** settle §5.

## 7. Case et al. 2016 view line (C1)

- **Rule (Eq. 5):** `phi_VL^EB = phi_EB ± 8` (deg). The ± means "equatorward" in either
  hemisphere, so it is minus in the north. `phi_EB` is "the most equatorward latitude at which
  P(A) ≥ 18%, which equates to Σj ≥ 1 erg cm⁻² s⁻¹". The paper cites Machol et al. (2012) for this
  threshold as roughly visible aurora.
- **How P(A) is defined (SWPC, Eq. 1):** `P(A) = 10 + 8 Σj`, using electron energy flux only, then
  smoothed, clipped and capped at 100%. The grid is geographic, with 1024 longitudes at 0.35 deg.
- **Where the 8 deg comes from:** a fit of `|phi_EB| − |phi_rep| = (0.00 ± 0.03) P(A)max +
  (7.65 ± 2.06)`. The paper says there is "no dependence on P(A)max".
- **Other view lines in the paper:**
  - Old SWPC line (Eq. 2): `phi_P(A)max ± (P(A)max/20 + 3)`.
  - Aurorasaurus line (Eq. 4): `phi_P(A)max ± (P(A)max/16 + 8)`.
- **Data:** 494 Aurorasaurus reports from March–April 2015, 85% of them positive. The model was
  OVATION Prime 2013, not the current OVATION 2020.
- **Results:**
  - 95.0% of positive reports were poleward of the line, with accuracy 91.2%
    (TP 246, TN 12, R 283).
  - The conclusion says "97% … accuracy of 95%" instead. The paper is internally inconsistent here,
    in both the manuscript and the version of record.
- **Caveats the authors give:**
  - Few negative reports, so accuracy mostly measures true positives.
  - Reporters cluster at the equatorward edge and near population.
  - The lines "should be treated as the most optimistic values".
  - OVATION does poorly during substorms and does not model auroral height or colour.
  - No local-time dependence, although most reports were pre-midnight.
  - Distances were measured along a meridian only.
  - Camera sensitivity can produce reports that are "equatorward".
- **Our note:** the rule is in **geographic** latitude, from SWPC's grid. It cannot be moved
  directly onto a Starkov CGM boundary, because it is measured from a model flux threshold, not
  from the Feldstein oval edge.

## 8. Viewing geometry

Take a spherical Earth with radius R = 6371 km and ignore refraction. An observer sees a point at
height h at elevation e. The Earth-centred angle between the observer and the point beneath the
aurora is:

`theta = arccos( R·cos(e) / (R + h) ) − e`

**Derivation:** take the triangle formed by Earth's centre, the observer and the aurora point. The
angle at the observer is 90 deg + e. By the law of sines, the angle at the aurora point is
arcsin(R cos e / (R + h)). The angles sum to 180 deg, which gives theta.

This is a standard derivation, not taken from one paper. The same formula (and the h = 100 row) is
in `space-weather-and-probability.md` §4.2. Looking along the magnetic meridian, theta ≈ the
difference in magnetic latitude.

| h | e = 0 deg | e = 3 deg | e = 5 deg | e = 10 deg |
|---|---|---|---|---|
| 100 km | 10.09 deg (1121 km) | 7.52 (836) | 6.25 (694) | 4.17 (463) |
| 110 km | 10.57 deg (1175 km) | 7.98 (888) | 6.68 (743) | 4.51 (502) |

**Cross-checks:**
- S1 p. A03-p3 says "the circle of ~10° around the observer represents a 180° field of sky view",
  assuming "emissions peak at an altitude of ~110 km". We get 10.57 deg for e = 0.
- S2 p. 602 says "~4.5° … represents a 160° field of sky view" at ~110 km, which is e = 10. We get
  4.51 deg.
- C1 §5 says "a simple estimate places this view-line in the region of 9–10° in latitude from the
  auroral oval", using aurora that "can reach over 400 km in altitude".

**Not modelled:**
- Atmospheric refraction, which lifts objects near the horizon by a fraction of a degree at
  e ≥ 3 deg. That makes the reach slightly larger. The amount was not checked here.
- How bright the lower border is.
- Extinction near the horizon.
- The altitude the Starkov boundary refers to, which S1 does not state.

## 9. Discrete oval vs diffuse aurora for the naked eye

- **S1 p. A03-p5:** "Diffuse aurora equatorward of the discrete/visible aurora, caused by high
  energy particles that are lost from the ring current/radiation belts, may be more visible from
  space than from the ground."
- **S5 §2 (PDF p. 27):** diffuse aurora "is identified by weak emissions and less well-defined
  structures, which may be hard to observe optically".
- **D1 Introduction:** "diffuse aurora appears as a faint glow, just visible to the naked eye, and
  spread across a large portion of the sky (Lui et al., 1973)". It lies "equatorward of the
  discrete auroral oval".
- **C1 §2:** ion precipitation "does not contribute to the visible aurora" but does contribute to
  "sub-visual auroral structures, including proton aurora … and Stable Auroral Red (SAR) arcs".

**Reading:** the equatorward boundary of the discrete oval (m = 1) is the defensible base for
naked-eye visibility. The diffuse boundary (m = 2) is an optimistic bound. However, m = 1 is the
less-verified table (§5). None of these sources gives a kR threshold for the naked eye.

## 10. Confidence and gaps

| Item | Status | Confidence |
|---|---|---|
| Paper identity, Eqs. (1)–(3), units, CGM colatitude | Verified (S1, S2, S3, S4) | High |
| Kp→AL coefficients 18, −12.3, 27.2, −2.0 | Verified (S1 Table 1, S2, S5, S7) | High (all trace to Starkov 1994b through S1/S2/S5) |
| Diffuse (m=2) and poleward (m=0) tables | S1 = S3 = S4 (all cells) | Medium-high: the original was not seen |
| Equatorward oval (m=1) table | **NOT verified**: 2 cells disputed (§5) | Medium. Nightside effect at Kp ≤ 5 is ≤ 0.45 deg; at Kp 7, MLT 00, up to 1.8 deg |
| Reproduction | Matches S5's plot within 0.26 deg (figure-read) | High for the implementation; does not settle §5 |
| Case et al. rule | Verified in manuscript and version of record | High for the text. It applies to OP13 and the geographic grid |
| Geometry | Standard derivation, matches S1/S2 field-of-view numbers | High |

**Gaps:**
1. Starkov (1994a, b) originals, which are needed to settle §5.
2. Whether CGM in Starkov's model equals AACGM-v2 at 110 km.
3. The altitude the boundaries refer to.
4. Any validation of Starkov boundaries against observations at Kp ≥ 6. S1's "Kp ≤ 7" is
   agreement between two models.
5. A Kp ≥ 8.8 fix for the non-monotonic AL cubic.
6. Whether 8 deg still applies with OVATION 2020.
7. A naked-eye kR threshold.

**What would change these conclusions:** the original Starkov table, or any other independent
transcription that sides with 1.16 or −20.24.
