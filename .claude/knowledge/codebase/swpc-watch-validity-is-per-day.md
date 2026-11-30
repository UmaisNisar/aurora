# SWPC watches have no "Valid To:" line; their validity is per UTC day

**When this matters:** parsing SWPC alerts/watches, or wondering why a storm watch has no effect on
"Conditions developing".

- **Watches (`WATA*`)** list their days under **"Highest Storm Level Predicted by Day:"**, e.g.
  `May 11:  G4 (Severe)   May 12:  None (Below G1)`.
  - Turn this into one `Watch` per UTC day (00:00–24:00Z), each with **that day's** G level.
  - "None (Below G1)" means no storm, not G1.
  - The year is not printed; take it from the issue time (a December watch can name January days).
- **Extended warnings** use **"Now Valid Until:"** instead of "Valid To:".
- **K-index alerts (`ALTK*`)** state no validity. Keep them as `observed` context only.
- **Superseded watches** ("THIS SUPERSEDES ANY/ALL PRIOR WATCHES") are not filtered out. That is
  harmless while the engine only asks whether any ≥G1 watch overlaps the window.

The engine drops a watch whose validity is null. A parser that reads only "Valid From/To" therefore
silently loses **every** watch, and the build still succeeds. That happened in Phase 1: the G4 watch
for 11 May 2024 vanished from the replay.

**How we found out:**
- Phase 1 data review, 2026-11-30.
- Fixed in `packages/providers/src/swpc.ts` (`parseDays`, "Now Valid Until").
- Pinned by provider tests that use the real WATA99 (May 2024) and an extended WARK04 text, stored in
  `packages/providers/src/fixtures/swpc-watch-texts.json`.
