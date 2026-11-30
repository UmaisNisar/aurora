# GFZ Kp/Hp30 forecast files update hourly; 2 of every 3 are shifted off the 3-hour grid

**When this matters:** reading `spaceweather.gfz.de/.../kp_product_file_FORECAST_PAGER_SWIFT_LAST.json`
or the Hp30 ensemble file, especially from a scheduled job that may run at any minute.

- **Shifted rows.** GFZ runs hourly. Only every third file has rows on the standard 3-hour Kp blocks
  (00, 03, … 21 UTC). The other two hold "interpolated, shifted 3-hr interval values" starting at
  01/04/07… or 02/05/08… UTC.
  - A lookup by exact block start turns every member into null, and the engine then silently drops
    GFZ.
  - `scripts/lib/grid.ts` `alignToBlocks` assigns each shifted value to the block it overlaps most.
    It throws on rows not on a whole hour, and says so in the provenance note.
  - The build **fails** if any scenario ends up entirely null.
- **Member count varies.** The docs say 12–20 members; we saw 10 in one probe and **4** in the
  recorded capture.
  - Never assume a count. The engine splits the GFZ weight (0.8) across however many members are
    present, and disclosures count only members with values.
- **No issue time.** The JSON states none. We use the `Last-Modified` header as the latest possible
  issue time, marked `issuedAtBasis: 'published-header'`, and the UI says "published", not "issued".
- **No CORS.** Fetch it server-side only.
- **No archive.** The forecast directories return 403, so past GFZ forecasts can't be replayed.
- **Unknown row labelling.** Whether a row time is the interval start or end is unconfirmed. The Hp30
  file's 00:00 row matched the observed 23:30–00:00 value, which hints at end-labelling. Ask GFZ
  before relying on sub-block timing.

**How we found out:**
- Phase 1, 2026-11-30: the capture (4 members, 02:06:56Z Last-Modified) and the data review, which
  read GFZ's product page on hourly runs.
- Pinned by `scripts/lib/grid.test.ts` (alignment) and the all-null guard in
  `scripts/build-bundle.ts`.
