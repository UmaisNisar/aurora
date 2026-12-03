# Phase 4 — Destination discovery (plan, 2026-12-03)

Branch `phase-4/destination-discovery` from `main` (= Phase 3, d69365a).

## Owner decisions in force ("do all milestones", 2026-12-02)

- Commit and push each phase when build, tests and review pass; one deploy for testing; one handoff at the end.
- Light pollution: NASA Black Marble (VNP46A4). It needs a free NASA Earthdata account that only the owner can
  create, so the pipeline gets the Black Marble step behind a `--black-marble <dir>` option. Until the data is
  there, every site and candidate says "darkness not yet measured" (`bortleEst: null`, which the engine already
  treats as unassessed and widens the range).
- No ORS key: drive times stay straight-line. The matrix-derived drive-time area is **not built** in Phase 4.
- $0 is absolute.

## The constraint that changes the roadmap: forecast-site count

Open-Meteo bills per location: about 47 weighted calls per site per day (sky hourly 24, ECMWF ensemble ~5.1 per
new run × ~4 runs, ERA5 climatology 3). The free tier is 10,000 a day, and one ensemble request for N sites costs
5.1·N against a 600-per-minute limit. Worker CPU grows with bytes per section (measured: 0.75 MB ≈ 6 ms,
2.3 MB ≈ 9 ms, limit 10 ms). So **≤ 300 forecast sites is not possible at $0**.

- **Target: 62 forecast sites** (two shards of 31 points, the size whose CPU is measured), ~2,900 calls a day.
  The Worker's hard stop rises from 3,000 to 4,500 (45% of the free tier).
- Every Open-Meteo section is split into point shards of ≤ 31 sites, one shard per cron invocation.
- Candidates (thousands of legal stops) inherit the forecast of their forecast site. They cost nothing per day.

## Work packages

### A. Python destination pipeline (`pipelines/destinations/`, agent)
1. Inputs (git-ignored under `pipelines/destinations/data/raw/`): Geofabrik `ontario-latest.osm.pbf`; Ontario
   Provincial Park Regulated; CPCAD; Parks Canada places. Every download is recorded in a manifest (URL, date,
   bytes, sha256).
2. Candidates: amenity=parking, tourism=viewpoint|picnic_site, natural=beach, leisure=slipway, highway=rest_area.
   Hard excludes of maps-routing-destinations §6 (reuse `excludeReason` rules), private-land/military polygons.
3. Protected-area tagging and access labels (§5.4): never upgraded on inference. Provincial park → "Inside a
   provincial park — check this park's night rules" (likely closed at night, never ranked first). Conservation
   area → "posted hours apply, often dawn–dusk". Otherwise "Public parking, hours unknown". Curated seed sites keep
   their verified access.
4. Water-to-north score (rays 320°–40° every 5°, 5 km) against OSM water polygons.
5. Merge points within 150 m (prefer the parking node).
6. Forecast sites: the 31 curated seed sites keep their ids and access; the remaining slots (to 62) are filled by
   greedy best-first selection with a minimum spacing, over the region within ~6 h of the Golden Horseshoe.
   Ranking: access label, named + operator, water-to-north, distance from towns (a selection heuristic only,
   never shown as darkness). Stable ids: `data/sites/site-ids.json` maps OSM object → `on-NNNN`, append-only.
7. mlat / mltOffsetH per forecast site through `pipelines/aacgm/add_mlat.py`; a 1° AACGM lookup grid for the
   region.
8. Black Marble step behind `--black-marble`, tested on a synthetic raster; absent → null.
9. Outputs:
   - `data/sites/forecast-sites.json` (same entry shape as seed-sites.json, plus `siteSetVersion`, sources,
     licence);
   - candidate tiles `apps/web/public/data/candidates/<lat>_<lon>.json` (2°) + `index.json` with version id, ODbL
     notice and per-tile counts. Each candidate has: id (OSM type/id), name, kind, lat/lon (5 dp), forecast site
     id, access label + reason, protected area name, water-to-north score, source URL.
10. pytest for the pure parts. Runs locally; a monthly rebuild recipe in the README.

### B. Sharded sections and the live catalog (agent)
- `SECTION_IDS` gains point shards for sky / ens / clim (ids like `sky`, `sky2`, `ens`, `ens2`, `clim1`,
  `clim1b`…) generated from the catalog size; cron dispatch by minute; KV writes stay well under 1,000/day.
- Live catalog = `data/sites/forecast-sites.json`; replays and the recorded bundle keep the frozen 31-site seed
  catalog (their raw captures only cover those points). The Worker imports the live catalog.
- Open-Meteo hard stop 4,500; per-minute check for the ensemble.
- Forecast-log record gains `siteSetVersion` (schema 2, documented).
- Phone: fetches all shards, merges, and fails per shard (a missing shard makes only its sites Can't tell).

### C. Web (agent, after A)
- Candidate dots at zoom ≥ 9 from the tiles in view; tapping one shows its access label, reason, protected area,
  source link, and "forecast from <site>".
- Briefing: "Other stops near here" (the site's candidates, best first, likely-closed greyed, never first).
- Attribution: ODbL notice for the candidate data; OGL – Canada / OGL – Ontario statements in About & data.
- "Darkness not yet measured" wherever darkness would show.

## Gate
- Builds; whole vitest + e2e + pytest pass; mutation check for each new test.
- Spot-check sheet (`docs/research/phase-4-spot-check.md`): 30 random candidates with OSM, park-page and
  satellite links. I check tags and park pages; the satellite look is the owner's.
- Automated: no likely-closed or permit site ranked first in any cluster.
- Worker deployed with the shards; CPU per shard measured on several runs; Open-Meteo cost per day measured.

## Not in Phase 4 (and why)
- Drive-time area: needs ORS. "Dark, no known public place to stop" gap layer: needs darkness data (Black Marble).
- ENS shortlist: replaced by sharding at 62 sites.
