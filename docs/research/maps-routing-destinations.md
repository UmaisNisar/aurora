# Maps, routing and destinations: research for Aurora v1

Research date: 2026-11-29. Scope: map rendering and basemap tiles, routing / drive time / isochrones,
destination datasets and discovery, and the privacy of all of these. Space weather, cloud, light
pollution rasters and hosting are covered elsewhere and are left out here, except where a basemap
or routing choice depends on hosting.

**How to read the evidence tags**

- **TESTED**: I made a real request on 2026-11-29 and quote what came back.
- **DOC**: read on the provider's own docs, terms or catalogue page on 2026-11-29.
- **SNIPPET**: seen only in a search-result snippet of an official page; the page itself could not be read.
- **UNVERIFIED**: from memory or inference; check before relying on it.

---

## 1. Summary of findings that change the design

1. **No free hosted service gives a 1–6 h driving isochrone.** openrouteservice caps driving
   isochrones at 1 h (DOC), Mapbox at 60 min (DOC), and the FOSSGIS Valhalla server rejected a
   360-minute request with `"Exceeded max time: 60"` (TESTED). The 1–6 h "drive-time radius" has to be
   derived from a one-to-many matrix, or self-hosted. See §4.2.
2. **Ontario provincial parks are not night destinations for day visitors.** Ontario Parks: "Only
   registered campers are allowed in a provincial park during the posted hours of closing", with a
   $155 minimum fine for entering or remaining after closing (DOC, Pinery rules page). Conservation
   areas are bound by O. Reg. 688/21 ("remain in the conservation area after the posted times" is
   prohibited) and many post dawn-to-dusk hours (SNIPPET). Many of the darkest "park" polygons in
   OSM are therefore off-limits at night.
3. **OSM tells us almost nothing about night access.** In a sample around Tobermory / northern Bruce
   Peninsula (bbox 44.9,-81.75,45.3,-81.2): 67 parking features, **0** with `opening_hours`, 43 with no
   `access` tag, 8 `permit`, 7 `customers`, 3 `private`, only 6 `access=yes` (TESTED, Overpass). The
   `dark_sky` key is used 47 times worldwide (TESTED, taginfo). Honest labels must default to
   "hours unknown".
4. **Live Overpass is not a usable app backend.** Two public instances failed a tiny query
   (overpass-api.de: "at capacity ... request queue is full"; overpass.private.coffee: 502) before a
   third attempt succeeded (TESTED). The OSM wiki says app usage "counts towards the sum of requests
   made by all your users" and "Commercial use should use self-hosted or paid Overpass servers" (DOC).
   Precompute the candidate set offline.
5. **Drive-time engines disagree by ~20%.** Toronto (43.65,-79.38) to near Tobermory (45.22,-81.58),
   same 289 km: OSRM demo **4.65 h**, FOSSGIS Valhalla **3.77 h** (TESTED). Show times as "about",
   rounded to 15 min, and do not mix engines within one ranking.
6. **OpenFreeMap dark style works today with no key** (TESTED: style 200 OK, tiles CORS `*`,
   planet build 2026-11-22). It is single-maintainer, no SLA. A Protomaps PMTiles extract is the
   fallback; measured sizes are in §3.3. **GitHub Releases cannot host the PMTiles file** for a
   browser: the asset 302s to a signed URL and neither response carries `Access-Control-Allow-Origin`
   (TESTED with curl; browser failure inferred from the missing header).

---

## 2. Map rendering library

| | MapLibre GL JS | Leaflet |
|---|---|---|
| Latest | **6.20.0**, 2026-11-27 (TESTED, npm registry) | **1.9.4**, 2023-05-18; 2.0.0-beta.5 on the `beta` tag (TESTED, npm) |
| Licence | BSD-3-Clause (TESTED, npm) | BSD-2-Clause (TESTED, npm) |
| Vector tiles + custom style JSON | Native | Needs a plugin (e.g. a MapLibre bridge), so you ship MapLibre anyway |
| Raster overlays (light pollution, clouds) | `raster` sources, opacity, blend in GPU | Image/tile layers, fine |
| Mobile performance | WebGL, smooth pinch/rotate; heavier bundle (unpacked npm package 30 MB, not the gzip bundle size; real bundle size UNVERIFIED) | Light, DOM-based, smooth for raster; poorer with many markers/vector |
| Breaking changes to know | v6: **ESM-only** (no UMD build), **WebGL2 required**, `setData` lost its 2nd arg (DOC, CHANGELOG) | 2.0 is still beta after 2+ years |
| PMTiles | `pmtiles` 4.5.0 (BSD-3) registers a `pmtiles://` protocol (DOC) | Via protomaps-leaflet (raster-style rendering) |

**Recommendation: MapLibre GL JS 6.x.** The app is a dark, vector, overlay-heavy map; that is what
MapLibre is for. Gotchas: handle WebGL context loss / no-WebGL2 with a visible "your browser can't
draw the map" message (never a blank screen); pin the exact version; render candidates as one
GeoJSON source with symbol/circle layers, not hundreds of DOM markers.

---

## 3. Basemap tiles at $0

### 3.1 Comparison

| Option | Free limits | Commercial / public app | Attribution | Reliability | Gotchas |
|---|---|---|---|---|---|
| **OpenFreeMap** (hosted) | "no limits on the number of map views or requests" (DOC). Offline downloads ≤3,000 tiles, ≤50 MB, ≤4 parallel, unique User-Agent (DOC, ToS) | Commercial "Yes" (DOC) | Required; automatic in MapLibre via TileJSON (DOC). TileJSON string: OpenFreeMap, © OpenMapTiles, Data from OpenStreetMap (TESTED) | "may discontinue it at any time without notice", "AS-IS", "I don't offer SLA guarantees" (DOC) | ToS also bans "Collect data from the service in automated ways" except offline downloads (DOC); vector maxzoom 14 (TESTED); styles: Positron, Bright, Liberty, **Dark**, Fiord, 3D (DOC) |
| **Protomaps PMTiles**, self-hosted file | None from Protomaps; you pay your host's egress | ODbL Produced Work (DOC) | OSM attribution required (DOC); example credit "Protomaps © OpenStreetMap" | As good as your host | Daily planet builds at build.protomaps.com, kept 1 week (DOC); "hotlinking is discouraged", copy to your own storage (DOC); planet is now **139.9 GB** (TESTED, builds.json 2026-11-29, v4.15.2), the docs still say ~120 GB |
| **MapTiler Cloud** Free | 5k map sessions/month, 100k API requests/month; service "will pause until the next month" when exceeded (DOC) | Free plan "Suitable for testing, PoC, prototyping, personal, or non-commercial use" (DOC) | MapTiler logo on the map (DOC) | Commercial SaaS | 5k sessions is one busy aurora night |
| **Stadia Maps** Free | 200,000 credits/month, 1 credit per standard tile, "No additional usage" (DOC) | "Commercial use not allowed" on Free (DOC) | Required (UNVERIFIED wording) | Commercial SaaS | Behaviour at limit not stated (DOC) |
| **CARTO basemaps** (Dark Matter) | Free with a **CARTO-issued API key**: 5,000,000 tile requests/month non-commercial, 1,000,000 commercial (DOC, basemap terms) | Commercial = "offered for a fee, that generates revenue (including through advertising)" (DOC) | "prominent and conspicuous", OSM + CARTO (DOC) | Revocable "at any time" without notice (DOC) | No client caching > 30 days, no server-side proxy/cache (DOC). The old keyless URLs are no longer the documented route (DOC, README says keys are required) |
| OSM Foundation raster tiles | No number; "heavy or inappropriate use" may be blocked (DOC) | Commercial services may lose access without notice (DOC) | Required, visible | No SLA | Raster, light style only; bulk/offline/prefetch prohibited (DOC). Not suitable. |

### 3.2 Recommendation

- **v1: OpenFreeMap tiles with our own copy of its `dark` style JSON.** Download
  `https://tiles.openfreemap.org/styles/dark` once (47 layers, TESTED), strip what we do not need
  (buildings, transit, aeroways), dim roads further, keep the `openmaptiles` source pointing at
  OpenFreeMap, and serve the style from our own origin. Zero keys, zero cost, CORS open, tiles carry
  `Cache-Control: max-age=315360000` on versioned URLs (TESTED), so the service worker can cache
  them.
- **Fallback: Protomaps PMTiles extract** with `@protomaps/basemaps` 5.7.2 (BSD-3, TESTED npm) and
  `namedFlavor('dark')` or `'black'` (DOC). Build the style at build time, not at runtime. Fonts and
  sprites: `protomaps.github.io/basemaps-assets` (DOC); the docs show only the `light` sprite path,
  so the dark sprite path is UNVERIFIED; copy the assets to our own origin.
- **Runtime switch:** if the OpenFreeMap style or first tile fails (timeout ~6 s), load the PMTiles
  style. Both share OpenMapTiles-like semantics only loosely, so keep two style files and test both.
- Do not use CARTO, MapTiler, Stadia for v1: keys exposed in the client, low caps or non-commercial
  clauses, and a public "is it worth the drive" app may be judged commercial later.

### 3.3 Protomaps extract sizes (TESTED, `pmtiles extract --dry-run` against build 20261129)

| Area (bbox) | Max zoom | Tiles | Archive size |
|---|---|---|---|
| Ontario bbox `-95.2,41.6,-74.3,57.0` | 15 | 4.03 M | **4.5 GB** |
| Ontario bbox | 13 | 287 k | **1.2 GB** |
| Southern Ontario `-84.0,41.6,-74.3,47.5` | 15 | 745 k | 1.4 GB |
| North America `-170,14,-50,72` | 15 | 42.3 M | **33 GB** |
| North America | 13 | 3.43 M | 8.5 GB |
| North America | 12 | 977 k | 4.1 GB |

Bboxes include neighbouring land/water; a polygon `--region` would be smaller. z13 is enough for a
"which park do I drive to" map (MapLibre overzooms); street-level detail is the navigation app's
job. Hosting needs HTTP range requests + CORS (the hosting research covers R2/Pages limits).
GitHub Releases fails CORS (TESTED, §1).

---

## 4. Routing, drive time, isochrones

### 4.1 Comparison

| Service | Free quota | Isochrone limit | Matrix limit | Terms that matter | Privacy |
|---|---|---|---|---|---|
| **openrouteservice** (HeiGIT), free key | Standard plan: Directions 2,000/day, 40/min; Isochrones 500/day, 20/min; Matrix 500/day, 40/min (**SNIPPET**; the plans page is a JS app I could not read). Daily quota is a rolling 24 h from first request (SNIPPET, FAQ) | **driving 1 h**, 120 km, 5 locations, 10 intervals (DOC, hosted-api-restrictions) | **3,500 elements/request** (e.g. 1×3,499), 25 with dynamic args (DOC) | Results licensed **CC-BY-SA 4.0**; OSM attribution required (DOC, ToS in app bundle). Repeated overuse → temporary block, account removal "without prior notice" (DOC) | Stores IP, API key and **full request and response for 7 days**; stores coordinates "anonymized to two decimal places" **indefinitely** (DOC, privacy page). Processed in the EU (DOC) |
| **OSRM demo** (router.project-osrm.org / FOSSGIS) | "Do not exceed 1 request per second" (DOC) | none (OSRM has no isochrone endpoint) | 1×200 accepted (TESTED); hard cap UNVERIFIED | "reasonable, non-commercial use-cases", "No scraping, no heavy usage", valid UA/referer, show attribution and a "fix the map" link (DOC). FOSSGIS German policy: "Websites with high traffic volumes are generally not permitted" (SNIPPET; fossgis.de blocked my fetch) | Logging policy UNVERIFIED |
| **FOSSGIS Valhalla** (valhalla1.openstreetmap.de, v3.9.3) | same FOSSGIS policy, 1 req/s (SNIPPET) | **60 min** (TESTED error 151) | **100 locations** (TESTED error 150) and **150 km path distance** (TESTED error 154) | as above | UNVERIFIED |
| **GraphHopper** Free | 500 credits/day, "limited credit count per minute" (DOC) | value blank for Free (DOC) | "5 locations" on Free (DOC) | "The Free Plan is for non-commercial use only" (DOC) | UNVERIFIED |
| **Stadia** Free | 200k credits/month; isochrone 20 credits, matrix 10 credits/element (DOC) | UNVERIFIED (Valhalla-based) | — | Non-commercial only (DOC) | — |
| **Mapbox** | Directions 100k req/mo, Matrix 100k elements/mo, Isochrone 100k req/mo (DOC) | **60 min**, 4 contours, 300 req/min (DOC) | 25 coordinates/request (UNVERIFIED) | Pairing results with a non-Mapbox map: UNVERIFIED (Product Terms PDF of 2026-10-20 found, not read) | Needs a public token in the client |
| **Google Routes** | pay-as-you-go credits | — | — | "Customer will not use the Google Maps Core Services with or near a non-Google Map" and "No Caching" (DOC, Maps Platform ToS) | — |

**Out:** Google (non-Google-map ban, verified). Mapbox and Stadia isochrones are capped at 1 h like the
rest. GraphHopper free is non-commercial and 5 locations.

### 4.2 What we need and how to get it at $0

**(a) Drive-time radius, 1–6 h.** Not available hosted. Options:

| Option | Cost | Honesty | Notes |
|---|---|---|---|
| A. **Matrix-derived approximate isochrone** (recommended) | 1 matrix call, shared with (b) | Label "approximate drive-time area" | Sample a ring grid: 24 bearings × 6 straight-line radii (75, 150, … 450 km) = 144 points. Get times in the same matrix call as the candidates. Per bearing, interpolate where time crosses 1, 2, … 6 h, build a star polygon, smooth it. Discard samples whose snapped location is > 2 km from the requested point (lakes; OSRM returns per-waypoint snap `distance`, TESTED field present) |
| B. No polygon: colour markers by drive time + a straight-line circle labelled "as the crow flies" | 0 extra | Fully honest | Fallback when routing is down |
| C. Self-host Valhalla/OSRM/ORS with raised limits | a server with several GB RAM for an Ontario graph (UNVERIFIED sizing) | Exact | Not $0 unless a free VM exists (hosting research) |
| D. Union of 1 h hosted isochrones | many calls | Wrong (cannot chain 1 h isochrones into 6 h) | Rejected |

**(b) One-to-many matrix**, user → ~50–300 candidates. ORS matrix: one request handles 1×(300
candidates + 144 ring samples) = 444 elements, under the 3,500 cap (DOC).

**(c) Route geometry** for the chosen destination: one ORS directions call (or OSRM demo `route`
with `overview=simplified`, TESTED 180-char polyline6). For turn-by-turn, hand off to the phone's
navigation app with a destination-only deep link (Google Maps URLs / Apple Maps; exact URL formats
UNVERIFIED here), so the precise origin never leaves the device for that step.

### 4.3 Call-volume arithmetic

Assumptions (to be replaced with real numbers): an active aurora night brings **1,000 sessions**,
concentrated in a 60–90 min window; 70% of users are in the Golden Horseshoe; 30% of sessions pick
a destination.

- **Origin cell:** round the user's location to a 0.05° grid (≈5.6 km N–S × ≈4 km E–W at 44°N).
  Worst-case origin error ≈ 3.5 km ≈ 3–5 min of driving, small against 1–6 h and the 20%
  engine disagreement.
- **Prefilter:** straight-line radius = hours × 100 km (Toronto→Tobermory detour factor 289/247 =
  1.17, TESTED; so 100 km/h straight-line is generous). Rank the static candidate set inside that
  circle by darkness, horizon and access confidence; send the top 300.
- **Cache key:** `(cell, candidate-set version, engine)`. OSM routing has no live traffic, so a
  cell's matrix is valid until the candidate set or road graph is rebuilt; TTL 30 days.
  CC-BY-SA allows storing ORS results with attribution (DOC).
- **Unique cells per night:** south-central Ontario holds most users in perhaps 150–300 occupied
  cells (UNVERIFIED estimate). So **≈ 200–300 matrix calls on night one, far fewer after** (cache hits).
- **Directions:** 300 route calls/night, cached by `(cell, destination)`.

| Endpoint | Calls/night (night one) | ORS daily quota | Per-minute peak | Fit |
|---|---|---|---|---|
| Matrix | 200–300 | 500 | 40/min | Fits daily; a storm spike of 100 new cells in 2 min exceeds 40/min → queue, show straight-line ranking meanwhile |
| Directions | ~300 | 2,000 | 40/min | Fits |
| Isochrones | 0 | 500 | — | Not used |

Without the cell cache, 1,000 sessions = 1,000 matrix calls, **double the daily quota**. The cache
is required, not an optimisation. Quotas belong to one key, so the key must sit behind a small
proxy that also does the caching (hosting research decides where). A key shipped in the PWA can be
lifted and its quota burned by anyone.

**Fallback chain:** ORS (via proxy, cached) → OSRM demo called from the proxy at ≤1 req/s (non-
commercial, low-volume use only, and only after emailing the operators) → straight-line estimate
clearly labelled "straight-line estimate, routing unavailable".

---

## 5. Destination data

### 5.1 Sources

| Source | What it gives | Licence | Use in Aurora |
|---|---|---|---|
| **OSM via Geofabrik PBF** | parking, viewpoints, beaches, slipways, picnic sites, park/protected polygons, water | ODbL 1.0 (DOC). Ontario 969 MB, Canada 6.1 GB, refreshed ~daily (DOC) | Main candidate source, extracted offline |
| **Overpass API** (live) | same, live | ODbL | Dev/QA only. 10,000 queries and 1 GB/day per *app* total, "divide those numbers by 100" for regular use, commercial → self-host/paid (DOC); flaky today (TESTED) |
| **CPCAD** (ECCC) | All Canadian protected & conserved areas, polygons, Dec 2025 release | **Open Government Licence – Canada** (TESTED, open.canada.ca API, modified 2026-03-25). File geodatabase download (DOC) | Classify candidates as inside provincial park / conservation reserve / national park / CA. Attribute list UNVERIFIED (data dictionary link looked broken, DOC) |
| **Ontario "Provincial Park Regulated"** | Ontario provincial park boundaries | Open Government Licence – Ontario (TESTED, data.ontario.ca API, 2024-07-23) | Flag "campers only after closing" |
| **Parks Canada "Places administered by Parks Canada"** | National parks/sites | OGL – Canada (TESTED, 2025-10-15) | Night-access rules are per park (UNVERIFIED); hand-curate |
| **PAD-US 4.x** (USGS) | US protected areas with a public-access attribute "primarily assigned categorically" (DOC) | Licence not stated on the overview page (DOC); USGS products are normally public domain (UNVERIFIED) | US expansion; field name/values (`Pub_Access`?) UNVERIFIED |
| **DarkSky International places** | 296 places with coordinates embedded in the finder page (TESTED); inside the Ontario bbox only **Quetico Provincial Park** is in Ontario (TESTED via post-id redirects) | No data licence. Terms of use cover images ("noncommercial, educational") and logos ("may not be used without permission") (DOC) | Do not scrape. Hand-enter the few relevant places from official park pages, link to DarkSky, no logos |
| **RASC Dark-Sky Preserves** | Canadian designations | rasc.ca returned 403 to both fetchers (TESTED) | UNVERIFIED; hand-curate from park sites, link out |
| **Ontario Crown land** | Crown Land Use Policy Atlas; "Crown land use policy area" dataset | OGL – Ontario (TESTED, data.ontario.ca) | Crown land is generally open for recreation; camping ≤21 days/site/year for Canadian residents, non-residents need a permit north of the French/Mattawa rivers (SNIPPET). Night presence on Crown land is not the issue; *reaching it safely and parking legally* is |

### 5.2 Pipeline proposal (offline, rebuilt monthly)

```
Geofabrik ontario-latest.osm.pbf
  └─ osmium tags-filter  → parking, viewpoint, beach, slipway, picnic_site, rest_area,
                           park / nature_reserve / protected_area polygons, water polygons
CPCAD gdb + Ontario Provincial Park Regulated + Parks Canada places
  └─ ogr2ogr → GeoPackage
Light-pollution raster (other agent)      DEM (MRDEM or Copernicus GLO-30)
        │                                   │
        └──────── Python build (geopandas / rasterio / shapely) ────────┘
              1. candidate points = parking centroids, viewpoints, beaches, slipways, picnic sites
              2. hard excludes (§6)
              3. tag each with containing protected area + its night rule
              4. darkness sample, northern-horizon score, water-to-north score
              5. merge points within 150 m into one site (prefer the parking node)
              6. access-confidence label (§5.4)
  → candidates.geojson (or FlatGeobuf), split by 2° tiles, + version id
  → served as static files; licensed ODbL (Derivative Database)
```

Size: the Tobermory sample had 67 parking + 21 viewpoints in ~1,900 km² (TESTED). After
excludes and merging, a statewide/provincial file should be in the low tens of thousands of
points, a few MB gzipped (UNVERIFIED estimate; measure on the first build). The client loads only
the 2° tiles inside the prefilter circle.

### 5.3 Discovery: POI-first, not grid-first

The brief's "grid of dark points snapped to nearby public parking" works in reverse better:
**start from legal stopping places, then score their darkness.** A grid of dark points snapped to
"the nearest parking within X m of a road" will often snap to a private lot or a park lot that
closes at dusk, and implies a stop exists when it does not. Use the grid only to find **gaps**:
dark cells with no candidate within 10 km are shown as "dark, but no known public place to stop";
never as a destination.

### 5.4 Access confidence labels (shown on every marker)

| Label | Rule |
|---|---|
| **Night access confirmed** | Hand-curated entry with a source URL and check date stating night access (e.g. a dark-sky preserve's public observing area). Re-verify yearly |
| **Public parking, hours unknown** | `amenity=parking` with `access=yes` or no access tag, not inside a closes-at-night area, no `opening_hours` saying closed |
| **Likely closed at night** | Inside an Ontario provincial park ("registered campers only" after closing), inside a conservation area (posted hours, often dawn–dusk), or `opening_hours` closed at night. Shown greyed, never ranked first, with the reason |
| **Campers only** | Provincial park and the user has said they hold a campsite permit (optional toggle) |

Never upgrade a label on inference. Show "unknown" plainly. Winter: add "may not be plowed"
for every site in Nov–Apr unless a curated entry says otherwise (OSM `winter_service` / `seasonal`
tag coverage UNVERIFIED).

### 5.5 Northern-horizon openness

- **Water-to-north proxy (cheap, recommended for v1):** cast rays from each candidate at bearings
  320°–40° every 5°, 5 km long, against OSM water polygons; score the fraction of ray length over
  water. North-facing Great Lakes / Georgian Bay / large-lake shores score high. Pure vector work,
  minutes per province.
- **DEM horizon (v1.1):** for the same bearings, sample terrain out to 15 km and keep the maximum
  elevation angle; "open north" if < 3°. Sources:
  - **MRDEM** (CanElevation, 30 m): OGL – Canada (TESTED, open.canada.ca, 2026-07-16). CDEM is the
    older product.
  - **Copernicus GLO-30**: COGs on AWS `copernicus-dem-30m` (DOC); free-of-charge licence, notice
    "produced using Copernicus WorldDEM-30 © DLR e.V. … provided under COPERNICUS by the European
    Union and ESA" for modified data (SNIPPET); commercial-use wording UNVERIFIED. Covers the US and
    beyond.
  - **SRTM**: public domain, 30 m, no data north of 60°N (UNVERIFIED).
  - Trees are the real blocker at most Ontario sites and are not in a bare-earth DEM. Whether MRDEM
    or Copernicus include canopy (DSM) is UNVERIFIED here. Treat the DEM score as "terrain", not
    "trees", and say so in the UI.

---

## 6. Safety and access rules (hard rules for the build)

1. Only points that are a mapped **parking area, official viewpoint, public beach, public boat
   launch, picnic site or rest area**. Never a bare road shoulder, `parking=street_side`/`lane`,
   driveway, or a point on a highway.
2. Exclude `access=private|no|customers|delivery|agricultural|forestry|military`. Treat
   `access=permit` as "permit needed" (Ontario Parks lots use it; 8 of 67 in the sample).
3. Exclude anything on `landuse=military`, inside private-land polygons, on ice, or on islands
   with no road access.
4. Provincial parks (Ontario): label "closed to day visitors after hours, $155 minimum fine"
   (DOC). Conservation areas: label "posted hours apply, often dawn–dusk" (SNIPPET).
5. Prefer sites with a name and an operator; down-rank unnamed lots.
6. Walk from parking to viewing spot > 300 m on a trail: say "walk in the dark".
7. Never claim cell coverage, plowing, washrooms, safety or legality we have not verified.
8. Every destination links to its source (OSM object, park page) so a user can check.

---

## 7. Privacy: who sees the user's location

| Recipient | What they get | Mitigation |
|---|---|---|
| Basemap host (OpenFreeMap or our PMTiles host) | IP + which tiles are viewed (reveals the area) | Unavoidable for a live map; cache tiles in the service worker; self-host PMTiles to keep it first-party |
| Routing (ORS via our proxy) | Rounded cell centre only; ORS keeps full request 7 days and 2-decimal coords indefinitely (DOC) | Proxy hides user IP; send the 0.05° cell centre, never raw GPS |
| Routing (OSRM demo direct from browser) | User IP + coordinates; retention UNVERIFIED | Don't call it from the browser |
| Overpass | Nothing at runtime | Offline pipeline |
| Navigation app hand-off | Destination only; the nav app has the location already | Destination-only deep link |
| Our proxy logs | Cell + IP | Log cell ids and counts, not IPs (security rule) |

Rounding to 0.05° (~4–5 km) keeps the routing answer useful and makes the origin a shared cell
rather than a home address. Raw GPS stays on the device.

---

## 8. Licensing and attribution obligations

| Component | Obligation |
|---|---|
| OSM data (tiles, candidates, routes) | "© OpenStreetMap contributors" visible on the map, link to openstreetmap.org/copyright |
| OpenFreeMap | "© OpenMapTiles Data from OpenStreetMap" required; OpenFreeMap credit "nice if you do" (DOC). Auto-shown by MapLibre from TileJSON (DOC) |
| Protomaps | ODbL Produced Work, OSM attribution (DOC); credit Protomaps (customary) |
| Candidate dataset built from OSM | It is a **Derivative Database** under ODbL: when published (we serve it to every client), offer it under ODbL and say so (UNVERIFIED legal reading; standard OSMF guidance) |
| openrouteservice results | CC-BY-SA 4.0 + OSM attribution (DOC). Cached results stay under CC-BY-SA |
| OSRM demo | Attribution + "fix the map" link (DOC) |
| CPCAD, Parks Canada, MRDEM | OGL – Canada attribution statement ("Contains information licensed under the Open Government Licence – Canada"; exact wording UNVERIFIED) |
| Ontario datasets | OGL – Ontario attribution statement (wording UNVERIFIED) |
| Copernicus DEM | Notice "produced using Copernicus WorldDEM-30 © DLR e.V. …" for derived products (SNIPPET) |
| DarkSky | No logos without permission; no images for commercial use (DOC). Link out only |
| MapLibre, pmtiles, @protomaps/basemaps | BSD-3 notices in the bundle's licence file |

Put all of this on an "About & data" page as well as the map attribution control.

---

## 9. Recommended v1 stack

| Piece | Choice | Fallback |
|---|---|---|
| Renderer | MapLibre GL JS 6.20.x (pinned) | Error state, not Leaflet |
| Basemap | OpenFreeMap tiles + own copy of its `dark` style | Protomaps Ontario z0–13 extract (1.2 GB) + `@protomaps/basemaps` dark/black |
| Matrix + approx. isochrone | ORS matrix via caching proxy, 1 call per origin cell | OSRM demo from proxy (after operator OK) → straight-line ranking |
| Route line | ORS directions, cached per (cell, destination) | OSRM demo route |
| Turn-by-turn | Destination-only deep link to the phone's nav app | — |
| Candidates | Offline build from Geofabrik + CPCAD + Ontario parks + curated list, static GeoJSON tiles | — |
| Horizon | Water-to-north rays (v1), DEM horizon (v1.1) | — |

---

## 10. Open questions and decisions

1. **Is Aurora "commercial"?** CARTO counts advertising as commercial; Stadia, GraphHopper, MapTiler
   Free and the OSRM demo are non-commercial only. If the app ever takes donations, ads or a paid tier,
   OpenFreeMap (commercial OK) and ORS (licence terms for commercial use on the free plan UNVERIFIED)
   are the only pieces above that may survive. Decide before launch.
2. **ORS quotas.** Confirm the Standard plan numbers on the live account page after signing up;
   the table above relies on a search snippet.
3. **Drive-time polygon:** option A (matrix-derived, approximate) vs option B (no polygon, markers
   coloured by time). A is prettier and more work; B is simpler and has nothing to be wrong about.
4. **Night-access curation:** who maintains the "night access confirmed" list, how often, and with
   what source? Candidates: Bruce Peninsula NP / Fathom Five, Torrance Barrens, Quetico, Killarney,
   Manitoulin (all UNVERIFIED for night rules).
5. **Engine disagreement:** OSRM demo and Valhalla differ by ~0.9 h on a 289 km trip. Pick one
   engine for ranking, and consider a calibration factor against a known reference.
6. **FOSSGIS policy:** the German policy page blocked automated fetches; read it in a browser and
   email fossgis-routing-server@openstreetmap.de before using the OSRM demo as a fallback.
7. **PMTiles hosting:** depends on the hosting research (range requests + CORS; GitHub Releases ruled out).
8. **US expansion:** confirm PAD-US public-access field values and US state/county park night rules.

---

## 11. Sources (all read or requested 2026-11-29)

- OpenFreeMap home and ToS: openfreemap.org, openfreemap.org/tos; style/tilejson: tiles.openfreemap.org/styles/dark, /planet
- npm registry: maplibre-gl, leaflet, pmtiles, @protomaps/basemaps
- MapLibre releases and CHANGELOG: github.com/maplibre/maplibre-gl-js
- Protomaps docs: docs.protomaps.com/basemaps/downloads, /pmtiles/cli, /deploy/, /basemaps/maplibre; build list build-metadata.protomaps.dev/builds.json; go-pmtiles v1.31.2
- MapTiler pricing; Stadia pricing; CARTO basemap-styles README and carto.com/legal/basemap-terms
- OSMF tile policy: operations.osmfoundation.org/policies/tiles
- ORS: giscience.github.io/openrouteservice/hosted-api-restrictions; ToS and privacy text from account.heigit.org bundle; plans (snippet of openrouteservice.org/plans)
- OSRM demo wiki; routing.openstreetmap.de/about.html; FOSSGIS policy (snippet)
- Valhalla: valhalla1.openstreetmap.de /status, /isochrone, /sources_to_targets, /route (tested)
- GraphHopper pricing; Mapbox isochrone docs and pricing; Google Maps Platform ToS and Routes policies
- Overpass: OSM wiki Overpass_API, overpass-api.de commons page and /api/status; taginfo API
- Geofabrik Canada page; open.canada.ca CKAN API (CPCAD, Parks Canada places, MRDEM); data.ontario.ca CKAN API
- ECCC CPCAD page; USGS PAD-US overview; DarkSky places finder and terms of use
- Ontario Parks Pinery rules and day-use FAQ; Crown land and O. Reg. 688/21 (snippets)
- AWS open data registry: Copernicus DEM; Copernicus licence (snippet)
