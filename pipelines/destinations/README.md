# Destination pipeline

Turns open data into the app's **forecast sites** (`data/sites/forecast-sites.json`) and the **candidate stops**
(`apps/web/public/data/candidates/`). Runs locally, offline after the downloads; nothing here runs in the app or
the Worker, and nothing calls Overpass.

The rules come from `docs/research/maps-routing-destinations.md` §5–§6 and the Phase 4 plan (package A).

## Run it

Python 3.14 on Windows; from the repo root (Git Bash):

```sh
python -m venv pipelines/destinations/.venv
pipelines/destinations/.venv/Scripts/python -m pip install -r pipelines/destinations/requirements.txt
PY="pipelines/destinations/.venv/Scripts/python -I"

$PY pipelines/destinations/fetch_sources.py      # ~1.3 GB into data/raw/ (git-ignored); updates sources.json
$PY pipelines/destinations/osm_extract.py        # one pass over the PBF -> data/raw/work/ (git-ignored)
$PY pipelines/destinations/build.py              # rules, merging, selection, ids, mlat, outputs
npx tsx pipelines/destinations/validate-sites.ts # forecast-sites.json against the bundle's zod schema
pipelines/destinations/.venv/Scripts/python -m pytest pipelines/destinations
```

`aacgmv2` has no Windows wheel for 3.14; pip builds it from source (it needs the MSVC build tools, as for
`pipelines/aacgm`). Every other package is a binary wheel. Docker is not needed.

### Monthly rebuild

1. `fetch_sources.py` (all sources; Geofabrik refreshes daily, the government sets a few times a year).
2. `osm_extract.py`, then `build.py`, then `validate-sites.ts` and pytest.
3. Review the diff: `site-ids.json` may only gain lines; a seed site must never change; read the counts that
   `build.py` prints and that `index.json` keeps, and compare them with last month's.
4. Commit `sources.json`, `data/sites/forecast-sites.json`, `data/sites/site-ids.json` and the candidate folder.
5. If a forecast site's id disappears, the Worker stops fetching it; the forecast log keeps `siteSetVersion`
   so old records still name the set they came from.
6. Before mid-January 2029, extend the mlat dates in `seed-sites.json` (`pipelines/aacgm/add_mlat.py`); this
   pipeline copies the seed's date keys for every new site (see `.claude/knowledge/codebase/magnetic-latitude-dates-run-out.md`).

The output is deterministic for the same inputs: everything is sorted, version ids are content hashes plus the
OSM data date, and `generatedAt` is the only clock time.

## What each step does

**Inputs** (`fetch_sources.py`, recorded in `sources.json` with URL, retrieval time, bytes and sha256):
Geofabrik `ontario-latest.osm.pbf`; Ontario *Provincial Park Regulated*; CPCAD 2025 (ECCC); *Places administered
by Parks Canada*.

**Extract** (`osm_extract.py`): candidate stops are `amenity=parking`, `tourism=viewpoint|picnic_site`,
`natural=beach`, `leisure=slipway`, `highway=rest_area` (nodes, open ways at their middle node, areas at their
centroid). It also keeps water areas (rasterised at ~100 m), military and private areas, islands, OSM areas named
"Provincial Park" or "Conservation Area", the Ontario boundary, and named places.

**Hard excludes** (§6; curated seed objects are never excluded):
- not one of the kinds above; `parking=street_side|lane|on_street`; `parking=underground|multi-storey` (no sky);
- `access=private|no|customers|delivery|agricultural|forestry|military`; `landuse=military`, `military=*`
  (these mirror `excludeReason` in `scripts/build-sites.ts`);
- a node that is part of a motorway, trunk, primary or secondary road ("a point on a highway"; service and
  residential roads are not excluded, because boat-launch nodes sit on them);
- inside a military area or a private area (`access=private|no` on a landuse/leisure/amenity/tourism area);
- more than 50 m inside a water area (on the water, ice in winter);
- on an island (`place=island|islet`) with no mapped parking: a proxy for "no road access".

**Access labels** (§5.4; never upgraded on inference, the most cautious finding wins, all findings are listed):

| Finding | `access` (core AccessStatus) | `closed` | Reason shown |
|---|---|---|---|
| any mapped `opening_hours` other than exactly `24/7` (no parser: `Mo-Su 00:00-24:00` and `24/7` with a comment count too) | `posted-hours-closed-at-night` | yes | Mapped hours: <value, cut at 60 characters> — may be closed at night |
| inside an Ontario provincial park | `check-park-rules` | yes | Inside a provincial park — check this park's night rules |
| inside a conservation area | `check-park-rules` | yes | Conservation area: posted hours apply, often dawn–dusk |
| `access=permit` | `permit-required` | no | Mapped as permit only (access=permit) |
| inside a national park / site | `check-park-rules` | no | Inside a national park or site — check this park's night rules |
| inside another protected area | `check-park-rules` | no | Inside a protected area — check its night rules |
| `amenity=parking` with an explicit `access=yes`, `public` or `permissive` | `public-parking-hours-unknown` | no | Public parking, hours unknown |
| any kind with no `access` tag | `unknown` | no | Parking / Viewpoint / Beach / Boat launch / Picnic site / Rest area, access not mapped |
| any kind with another `access` value (e.g. `destination`) | `unknown` | no | <Kind>, access=<value> |

Park night access is never claimed from park type: a park only ever makes a label more cautious. Curated seed
sites keep their hand-checked access verbatim. Label order (best first): verified, public parking, unknown,
check park rules, permit, likely closed. `permissive` (open until the owner says otherwise) is read as public.
An untagged lot is never called public: most are business or private lots that nobody tagged.

**Water to the north** (§5.5): 17 rays at 320°–40° every 5°, 5 km long, sampled every 100 m against the water
raster; the score is the fraction of samples over water. It is kept on every candidate (`waterN`) as data and used
in the selection score, but it does **not** set a site's horizon: every pipeline site has `openWaterNorth: false`
(horizon 5°). The score agreed with the hand-set seed values on only 23 of 31 seeds. Seeds keep their own values.

**Merge**: points within 150 m (single linkage) become one stop; the seed object, else the parking, is kept as the
point; the label is the most cautious member's.

**Forecast sites** (62 = two shards of 31): the 31 seed sites keep their ids, coordinates, access and mlat. The
other 31 are chosen best-first among stops within 360 km straight line of Toronto (43.65, −79.38): the app's own
estimate `km × 1.25 / 75 km/h` (`packages/core/src/geo`, `M0.straightLine`) at its longest drive preset of 6 h.
Only stops that are explicitly public parking (see the label table) or a viewpoint, beach, boat launch, picnic site
or rest area qualify, and never one that is likely closed, posted closed or permit-only (the build fails if a
pipeline site's marker is any of these); an untagged lot stays a candidate but never becomes a pipeline site or
its marker. They must
also be at least 25 km from every OSM `place=city` node and 10 km from every `place=town` node (darkness is not
measured yet and the engine treats an unassessed site as Bortle 4, so picks stay away from settlements), not on an
island, and not built-up (built-up = more than 30 mapped parking lots of
any access, private and customer lots included, within 3 km; a city or town node turned out to be a poor proxy
for a city's extent). Ranking: access label first, then a selection score = name (1) + operator (0.5) +
2 × water-to-north + 1.5 × min(km to the nearest city or town, 30) / 30 + mapped parking (0.5). City/town distance and
lot density are selection heuristics only: never output, never presented as darkness. A pick must be ≥ 35 km
from every other forecast site. A pipeline site is then moved to a better-labelled qualifying stop of its own
cluster only if that stop also keeps 35 km from every other site (`geo.settle_sites`); so a better-labelled stop
that is too close to another site stays a candidate. The build then checks the spacing on the final sites and
fails below 35 km (`counts.minPipelineSpacingKm`). Seed sites are curated and may be closer to each other. If fewer than 31
stops qualify, the build keeps fewer, prints a warning and records `pipelineSites` in `index.json`.

**Clusters**: every stop takes the id of its nearest forecast site, **only within 25 km**. Stops farther away are
dropped from the tiles (and counted in `index.json` as `farFromSites`): a forecast 30–60 km away would be shown as
if it were for that stop. Order inside a cluster (`rank`, 1 = the marker): likely-closed and permit stops last;
then the forecast site's own stop (so a curated seed stays its marker unless it is likely closed or permit-only);
then (pipeline clusters only) qualifying stops; then label, not built-up, 5 km distance band, selection score.
The build fails if any cluster ranks a likely-closed or permit stop first while another exists, or if a pipeline
site's marker is an untagged lot.

**Ids**: `data/sites/site-ids.json` maps OSM object → `on-NNNN`, append-only. New ids continue after the highest id
ever issued or retired; `on-0009` and `on-0010` (a gap in the seed list) are retired and never handed out.
**One id = one OSM object (one place), forever**: the forecast log and verification key on the site id and fetch
truth at its coordinates, so an id never moves. An object keeps its id on every rebuild; an object picked for the
first time always gets a new id; an id whose object is no longer picked stays in the registry and is never handed
to anything else.

**Site order is a contract**: the Worker cuts its Open-Meteo point shards of 31 by catalog index, so
`forecast-sites.json` is not sorted by id. The 31 seed sites come first, in `seed-sites.json` order. On a rebuild
every surviving site keeps its index; new sites (with new ids) first fill the slots of sites that left, then go
at the end (`ids.order_sites`, tested). Each refilled slot is listed in `index.json` `counts.reusedSlots`
(`{slot, was, now}`): the slot is reused, the dropped id is not. The previous order is read from the existing `forecast-sites.json` (the
`seed-copy-temp` placeholder counts as seeds only). Only if a vacated slot cannot be refilled are later sites moved
up; the build then prints a warning and lists them in `index.json` `counts.shiftedSites`. At most 93 sites.

**Magnetic latitude**: `mlat`, `mlatByDate` (the same date keys as `seed-sites.json`) and `mltOffsetH` come from
`pipelines/aacgm/add_mlat.py`'s functions, imported unchanged; the top-level `mlat` is the 2026-11-30 value, as in
`seed-sites.json` (the build checks this for every seed and that add_mlat still reproduces a seed's value). `aacgm-grid.json` in the candidate folder is a 1°
lookup grid (40–48°N, 85–74°W) for the same dates.

**Darkness**: `bortleEst` stays `null` ("darkness not yet measured"). `--black-marble <dir>` samples NASA VNP46A4
yearly radiance (HDF5 tiles from LAADS, free Earthdata login) as `nightRadiance` / `radiance`; it does not convert
radiance to a Bortle class: **the radiance → Bortle conversion has not been chosen yet**, so `bortleEst` stays
`null` even when radiance is present. Without the option nothing is added.

## Outputs

- `data/sites/forecast-sites.json`: `{schema: 1, siteSetVersion, generatedAt, sources, licence, attribution,
  method, sites}`. Each site is a `seedSiteSchema` entry; `flags` holds `seed-list` or `pipeline` (and
  `likely-closed` when it applies).
- `apps/web/public/data/candidates/<lat>_<lon>.json`: 2° tiles named by their south-west corner, compact JSON
  `{version, tile, candidates: [...]}`. Fields are described in `index.json`.
- `apps/web/public/data/candidates/index.json`: version id, ODbL notice, attributions, per-tile counts and bbox,
  per-site marker (rank 1 of its cluster) and count, and the build counts.

## Licences and attribution

- **OpenStreetMap** (ODbL 1.0): the candidate tiles and the OSM-derived parts of the forecast sites are a
  **Derivative Database** of OSM and are published under the ODbL. Show "© OpenStreetMap contributors" with a
  link to https://www.openstreetmap.org/copyright, and say the candidate data is available under the ODbL.
- **CPCAD** and **Places administered by Parks Canada**: "Contains information licensed under the Open Government
  Licence – Canada."
- **Provincial Park Regulated**: "Contains information licensed under the Open Government Licence – Ontario."
- **NASA Black Marble** (only if used): NASA data, no restrictions; cite the product (VNP46A4).
