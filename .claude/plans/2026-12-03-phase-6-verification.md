# Phase 6 — Verification and calibration infrastructure (plan, 2026-12-03)

Branch `phase-6/verification`, from the Phase 5 commit. Spec: methodology §12.1–§12.4.

## Work
- `packages/verification` (pure TS, no I/O): Brier, BSS against a reference forecast, log loss, reliability bins
  with counts, reliability slope/intercept (logistic fit of outcome on logit p), ROC AUC, and a **block
  bootstrap by night** for 95% CIs. Known-answer tests from hand-worked examples.
- Truth fetchers (scripts, GitHub Actions only, never the Worker):
  - activity: GFZ Kp (definitive when published; until then the "nowcast" values, marked `provisional` and
    never used for the calibration switch);
  - sky: Open-Meteo historical/ERA5 total cloud at the forecast sites (≈ 5-day lag), one request per run batch.
- Matching: a log record is **matured** once truth covers its whole window. Component outcomes:
  - activity: did observed Kp reach the record's slot `kpReq` in any dark slot of the window;
  - sky: did ERA5 show a clear dark slot (the methodology's clear threshold).
  The forecast is the record's `components` share. Dedupe on (siteId, windowStart, leadTargetH).
- Report job (nightly GitHub Actions, ~1–2 min): writes `reports/<date>/verification.json` and a static
  `reports/<date>/index.html` (inline SVG reliability diagrams) to the `forecast-log` branch: per component,
  per lead bin (0–6, 6–24, 24–72 h), with n, number of independent nights, BSS with CI, and reliability. The
  sample size is stated plainly; an empty bin says "no matured records yet".
- The pre-registered "Calibrated" switch (§12.3) as a pure function: ≥ 30 independent event nights, ≥ 300
  evaluations, BSS > 0 with CI excluding 0, slope CI inside [0.7, 1.3], intercept CI including 0. It is computed
  and reported, never applied automatically: the app label stays Experimental until the owner decides.
- End-to-end and kpReq verification need outcome reports (Phase 5 opt-in uploads, via the admin endpoint).
  The report counts what exists and the response rate; no fit until the thresholds are met.
- Actions housekeeping: bump `actions/checkout` and `actions/setup-node` to the Node-24 majors; keep the total
  well under 2,000 min/month (log ≈ 660–900 + report ≈ 60).

## Gate
The first component reliability report from real logged forecasts, with whatever sample size exists stated
plainly (days into the log, it will be very small).
