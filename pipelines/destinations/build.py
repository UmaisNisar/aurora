"""Step 2: candidates + forecast sites from the extract (osm_extract.py) and the protected-area datasets.

Usage (from the repo root):
    pipelines/destinations/.venv/Scripts/python -I pipelines/destinations/build.py [--black-marble <dir>]

Writes data/sites/forecast-sites.json, data/sites/site-ids.json (append-only) and the candidate tiles in
apps/web/public/data/candidates/. See README.md for the rules each step applies.
"""

import argparse
import datetime as dt
import gzip
import hashlib
import json
import pickle
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / "pipelines" / "aacgm"))
sys.dont_write_bytecode = True  # importing add_mlat must not leave __pycache__ in pipelines/aacgm

import numpy as np  # noqa: E402
import shapely  # noqa: E402
from pyogrio.raw import read  # noqa: E402
from rasterio.warp import transform as warp_points  # noqa: E402

import config  # noqa: E402
import geo  # noqa: E402
import ids  # noqa: E402
import rules  # noqa: E402

RAW = HERE / "data" / "raw"
WORK = RAW / "work"
SITES_DIR = ROOT / "data" / "sites"
TILES_DIR = ROOT / "apps" / "web" / "public" / "data" / "candidates"
TILE_DEG = 2
MAX_GZIP_BYTES = 5_000_000
KIND_LABEL = {"parking": "Parking area", "rest_area": "Rest area", "slipway": "Boat launch", "viewpoint": "Viewpoint",
              "beach": "Beach", "picnic_site": "Picnic site"}
# Protected-area precedence for the one name shown on a candidate.
AREA_ORDER = [rules.PROVINCIAL_PARK, rules.NATIONAL_PARK, rules.CONSERVATION_AREA, rules.PROTECTED_AREA]
ODBL = ("Candidate stops: derived from OpenStreetMap data (c) OpenStreetMap contributors. This candidate database is "
        "made available under the Open Database License (ODbL) 1.0: https://opendatacommons.org/licenses/odbl/1-0/. "
        "Source data: https://www.openstreetmap.org/copyright")
OGL = ["Contains information licensed under the Open Government Licence - Canada (CPCAD; Places administered by Parks Canada).",
       "Contains information licensed under the Open Government Licence - Ontario (Provincial Park Regulated)."]


def dump(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=False)


def write_json(path: Path, obj, indent: int | None = 1) -> int:
    text = (json.dumps(obj, ensure_ascii=False, indent=indent) if indent else dump(obj)) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    return len(text.encode("utf-8"))


def rows(path: str, **kw) -> tuple[list[dict], np.ndarray]:
    meta, _, geom, data = read(path, **kw)
    fields = list(meta["fields"])
    return [dict(zip(fields, v)) for v in zip(*data)], shapely.from_wkb(geom)


def title_park(row: dict) -> str:
    base = re.sub(r"\s*\(.*\)\s*$", "", row["PROTECTED_AREA_NAME_ENG"] or row["COMMON_SHORT_NAME"] or "").title()
    return re.sub(r"\bMc(\w)", lambda m: "Mc" + m.group(1).upper(), base)


class ProtectedAreas:
    """Every protected polygon a point lies in: Ontario parks + Parks Canada (WGS84), CPCAD (Albers), OSM-named."""

    def __init__(self, osm_protected: list):
        s, w, n, e = config.BBOX
        parks, g1 = rows(str(RAW / "provincial-park-regulated.geojson"), bbox=(w, s, e, n))
        pc, g2 = rows(str(RAW / "parks-canada-places.geojson"), bbox=(w, s, e, n))
        self.wgs = [(rules.PROVINCIAL_PARK, title_park(r), g) for r, g in zip(parks, g1)]
        self.wgs += [(rules.classify_protected(r["DESC_EN"] or "", r["PLACE_TYPE_E"] or ""), (r["DESC_EN"] or "").strip(), g)
                     for r, g in zip(pc, g2)]
        self.wgs += [(kind, name, g) for _key, name, kind, g in osm_protected]
        gdb = f"/vsizip/{RAW / 'ProtectedConservedArea_2025.zip'}/ProtectedConservedArea_2025.gdb"
        meta, _, geom, data = read(gdb, layer="ProtectedConservedArea_2025", where="LOC = 9", return_fids=False)
        self.crs = meta["crs"]
        fields = list(meta["fields"])
        cp = [dict(zip(fields, v)) for v in zip(*data)]
        self.alb = [(rules.classify_protected(r["NAME_E"] or "", r["TYPE_E"] or ""), (r["NAME_E"] or "").strip(), g)
                    for r, g in zip(cp, shapely.from_wkb(geom))]
        self.counts = {"ontarioParks": len(parks), "parksCanada": len(pc), "cpcadOntario": len(cp), "osmNamed": len(osm_protected)}

    def lookup(self, lats: list[float], lons: list[float]) -> list[list[tuple[str, str]]]:
        out: list[list[tuple[str, str]]] = [[] for _ in lats]
        xs, ys = warp_points("EPSG:4326", self.crs, lons, lats)
        for polys, px, py in ((self.wgs, lons, lats), (self.alb, xs, ys)):
            tree = shapely.STRtree(shapely.points(px, py))
            for kind, name, g in polys:
                for i in tree.query(g, predicate="contains"):
                    out[i].append((kind, name))
        return [sorted(set(a), key=lambda kn: (AREA_ORDER.index(kn[0]), kn[1])) for a in out]


class WaterRaster:
    def __init__(self):
        self.grid = np.load(WORK / "water.npy")
        meta = json.loads((WORK / "water.json").read_text())
        self.s, self.w, self.n, self.e = meta["bbox"]
        self.dlat, self.dlon = meta["cellDeg"]

    def is_water(self, lats: np.ndarray, lons: np.ndarray) -> np.ndarray:
        r = np.floor((self.n - lats) / self.dlat).astype(int)
        c = np.floor((lons - self.w) / self.dlon).astype(int)
        ok = (r >= 0) & (r < self.grid.shape[0]) & (c >= 0) & (c < self.grid.shape[1])
        out = np.zeros(lats.shape, dtype=bool)
        out[ok] = self.grid[r[ok], c[ok]] == 1
        return out


def selection_score(c: dict, d_town_km: float) -> float:
    """Selection heuristic only (never shown, never called darkness): name, operator, water to the north,
    distance from the nearest city or town (capped at 30 km), mapped parking."""
    return round((1.0 if c["name"] else 0) + (0.5 if c["operator"] else 0) + 2.0 * c["waterN"]
                 + 1.5 * min(d_town_km, 30) / 30 + (0.5 if c["parkingMapped"] else 0), 4)


def load_seeds() -> tuple[list[dict], dict[str, str]]:
    seed = json.loads((SITES_DIR / "seed-sites.json").read_text(encoding="utf-8"))
    picks = json.loads((SITES_DIR / "site-picks.json").read_text(encoding="utf-8"))
    osm_of = {p["id"]: p["osm"] for p in picks}
    return seed["sites"], osm_of


def main(black_marble: str | None) -> None:
    extract = json.loads((WORK / "candidates.json").read_text())
    raw_cands = extract["candidates"]
    osm_stamp = extract["osmTimestamp"] or "unknown"
    places = json.loads((WORK / "places.json").read_text())
    with open(WORK / "polygons.pkl", "rb") as f:
        polys = pickle.load(f)
    seeds, seed_osm = load_seeds()
    seed_by_osm = {seed_osm[s["id"]]: s for s in seeds}
    counts: dict = {"raw": len(raw_cands)}

    # Region: inside Ontario (OSM admin boundary) and within RADIUS + CAP of the origin.
    if not polys["ontario"]:
        raise SystemExit("no Ontario boundary in the extract")
    ontario = shapely.union_all(polys["ontario"])
    shapely.prepare(ontario)
    lat = np.array([c["lat"] for c in raw_cands])
    lon = np.array([c["lon"] for c in raw_cands])
    d0 = geo.haversine_km(config.ORIGIN[0], config.ORIGIN[1], lat, lon)
    in_region = (d0 <= config.RADIUS_KM + config.CAP_KM) & shapely.contains_xy(ontario, lon, lat)
    cands = [dict(c, d0=float(d)) for c, d, ok in zip(raw_cands, d0, in_region) if ok or c["osm"] in seed_by_osm]
    counts["inRegion"] = len(cands)

    # Hard excludes (§6). Curated seed objects are never excluded: their access was checked by hand.
    excluded: dict[str, int] = {}
    pts = shapely.points([c["lon"] for c in cands], [c["lat"] for c in cands])
    tree = shapely.STRtree(pts)
    inside_private = set()
    for _key, g in polys["private"]:
        inside_private.update(int(i) for i in tree.query(g, predicate="contains"))
    island_of: dict[int, int] = {}
    for k, (_key, g) in enumerate(polys["island"]):
        for i in tree.query(g, predicate="contains"):
            island_of.setdefault(int(i), k)
    kept = []
    for i, c in enumerate(cands):
        why = rules.exclude_reason(c["tags"])
        if not why and c.get("onMajorRoad"):
            why = "point on a major road"
        if not why and c.get("onWater"):
            why = "on the water (ice in winter)"
        if not why and i in inside_private:
            why = "inside a private or military area"
        if why and c["osm"] not in seed_by_osm:
            excluded[why] = excluded.get(why, 0) + 1
            continue
        kept.append(i)
    islands_with_parking = {island_of[i] for i in kept if i in island_of and cands[i]["tags"].get("amenity") == "parking"}
    survivors = []
    for i in kept:
        cands[i]["island"] = i in island_of
        if i in island_of and island_of[i] not in islands_with_parking and cands[i]["osm"] not in seed_by_osm:
            excluded["on an island with no mapped parking"] = excluded.get("on an island with no mapped parking", 0) + 1
            continue
        survivors.append(cands[i])
    cands = survivors
    counts["afterExcludes"] = len(cands)
    counts["excluded"] = dict(sorted(excluded.items()))

    # Protected areas and access labels (never upgraded; curated seeds keep their verified access verbatim).
    areas = ProtectedAreas(polys["osm-protected"])
    counts["protectedPolygons"] = areas.counts
    found = areas.lookup([c["lat"] for c in cands], [c["lon"] for c in cands])
    water = WaterRaster()
    for c, a in zip(cands, found):
        c["kind"] = rules.kind_of(c["tags"]) or "viewpoint"
        c["area"] = a[0][1] if a else None
        seed = seed_by_osm.get(c["osm"])
        if seed:
            st = seed["access"]["status"]
            c["label"] = {"status": st, "likelyClosed": st == "posted-hours-closed-at-night", "reason": seed["access"]["note"]}
            c["seedId"] = seed["id"]
            c["lat"], c["lon"] = seed["lat"], seed["lon"]  # the curated point, as the seed site has it
        else:
            c["label"] = rules.access_label(c["tags"], [k for k, _ in a])
        c["waterN"] = geo.water_to_north(c["lat"], c["lon"], water.is_water)

    # Merge points within 150 m, preferring the curated seed, then the parking node.
    def pref(c: dict) -> tuple:
        return (0 if "seedId" in c else 1, rules.KINDS.index(c["kind"]), 0 if c["tags"].get("name") else 1, c["osm"])

    groups = geo.merge_close(cands, config.MERGE_RADIUS_M, pref)
    merged = []
    for g in groups:
        members = [cands[i] for i in g]
        rep = members[0]
        label = rep["label"] if "seedId" in rep else rules.most_cautious([m["label"] for m in members])
        named = next((m for m in members if m["tags"].get("name")), None)
        merged.append({
            "id": rep["osm"], "name": named["tags"]["name"] if named else None, "kind": rep["kind"],
            "lat": round(rep["lat"], 5), "lon": round(rep["lon"], 5), "label": label, "rank": rules.label_rank(label),
            "area": next((m["area"] for m in members if m["area"]), None), "waterN": rep["waterN"],
            "operator": next((m["tags"]["operator"] for m in members if m["tags"].get("operator")), None),
            "parkingMapped": any(m["kind"] == "parking" for m in members), "seedId": rep.get("seedId"),
            "d0": rep["d0"], "members": len(members), "island": rep["island"],
        })
    counts["afterMerge"] = len(merged)
    missing = sorted(set(seed_osm.values()) - {m["id"] for m in merged})
    if missing:
        raise SystemExit(f"seed objects missing from the candidates: {missing}")

    # Selection heuristic and forecast sites.
    m_lat, m_lon = np.array([m["lat"] for m in merged]), np.array([m["lon"] for m in merged])

    def dist_to(kind: str) -> np.ndarray:
        ps = [p for p in places if p["place"] == kind]
        return geo.nearest(m_lat, m_lon, np.array([p["lat"] for p in ps]), np.array([p["lon"] for p in ps]))[1]

    d_town = np.minimum(dist_to("city"), dist_to("town"))
    km_xy = lambda la, lo: shapely.points(np.asarray(lo) * geo.KM_PER_DEG_LAT * np.cos(np.radians(44)), np.asarray(la) * geo.KM_PER_DEG_LAT)  # noqa: E731
    lots = [c for c in raw_cands if c["tags"].get("amenity") == "parking"]
    lot_tree = shapely.STRtree(km_xy([c["lat"] for c in lots], [c["lon"] for c in lots]))
    q, _ = lot_tree.query(km_xy(m_lat, m_lon), predicate="dwithin", distance=config.URBAN_RADIUS_KM)
    n_lots = np.bincount(q, minlength=len(merged))
    clear = geo.clear_of(m_lat, m_lon, places, config.MIN_KM_FROM_PLACE)
    for m, dt_, n, far in zip(merged, d_town, n_lots, clear):
        m["score"] = selection_score(m, float(dt_))
        m["rural"] = bool(n <= config.URBAN_MAX_LOTS and not m["island"])
        m["eligible"] = m["rural"] and bool(far) and rules.pipeline_marker_ok(m["kind"], m["label"])
    order = lambda m: (m["rank"], -m["score"], m["id"])  # noqa: E731
    seed_points = [(s["lat"], s["lon"]) for s in seeds]
    pool = sorted((m for m in merged if m["seedId"] is None and m["eligible"] and m["d0"] <= config.RADIUS_KM), key=order)
    picks = geo.select_spaced(seed_points, [(m["lat"], m["lon"]) for m in pool], config.FORECAST_SITES, config.MIN_SPACING_KM)
    counts["pipelineSites"] = len(picks)
    if len(picks) + len(seeds) < config.FORECAST_SITES:
        print(f"WARNING: only {len(picks)} pipeline sites qualify at {config.MIN_SPACING_KM} km spacing (target "
              f"{config.FORECAST_SITES - len(seeds)}); keeping fewer")
    by_id = {m["id"]: m for m in merged}
    site_cands = [by_id[seed_osm[s["id"]]] for s in seeds] + [pool[i] for i in picks]

    # A pipeline site moves to a better-labelled eligible stop of its own cluster when one exists that keeps the
    # minimum spacing (seed sites are fixed). Spacing is then checked on the final sites.
    eligible = [m for m in merged if m["eligible"]]
    site_cands = geo.settle_sites(site_cands, len(seeds), eligible, config.CAP_KM, config.MIN_SPACING_KM, order)
    spacing = geo.min_spacing_km([(m["lat"], m["lon"]) for m in site_cands], movable_from=len(seeds))
    counts["minPipelineSpacingKm"] = round(spacing, 1)
    if spacing < config.MIN_SPACING_KM:
        raise SystemExit(f"a pipeline site is {spacing:.1f} km from another site (< {config.MIN_SPACING_KM})")
    s_lat = np.array([m["lat"] for m in site_cands])
    s_lon = np.array([m["lon"] for m in site_cands])
    near, dist = geo.nearest(m_lat, m_lon, s_lat, s_lon)

    registry_path = SITES_DIR / "site-ids.json"
    registry = (json.loads(registry_path.read_text(encoding="utf-8")) if registry_path.exists() else
                {"note": "Append-only: OSM object -> forecast-site id. Never edit or reuse an id. on-0009 and on-0010 were "
                         "never published but are retired so they cannot be confused with an earlier seed list.",
                 "retired": ["on-0009", "on-0010"], "ids": {seed_osm[s["id"]]: s["id"] for s in seeds}})
    registry, site_id_of = ids.assign_ids(registry, [m["id"] for m in site_cands])
    for s in seeds:
        if site_id_of[seed_osm[s["id"]]] != s["id"]:
            raise SystemExit(f"registry disagrees with seed id {s['id']}")

    # Assign every candidate to its forecast site; rank inside each cluster (1 = the marker).
    clusters: dict[str, list[dict]] = {}
    site_osm = {site_id_of[m["id"]]: m["id"] for m in site_cands}
    seed_ids = {s["id"] for s in seeds}
    for m, j, d in zip(merged, near, dist):
        if d <= config.CAP_KM:
            m["site"] = site_id_of[site_cands[j]["id"]]
            m["dSite"] = round(float(d), 1)
            clusters.setdefault(m["site"], []).append(m)
    counts["farFromSites"] = len(merged) - sum(len(v) for v in clusters.values())
    for sid, members in clusters.items():
        # Display order: never a likely-closed or permit stop first while another exists; then the forecast site's
        # own (curated or picked) stop; then label, not built-up, 5 km distance band, selection score.
        pipe = sid not in seed_ids
        members.sort(key=lambda m: (m["rank"] >= 4, 0 if m["id"] == site_osm[sid] else 1, pipe and not m["eligible"],
                                    m["rank"], 0 if m["rural"] else 1, int(m["dSite"] // 5), -m["score"], m["id"]))
        if pipe and not members[0]["eligible"]:
            raise SystemExit(f"{sid}: marker {members[0]['id']} is not public parking or a viewpoint/beach/launch/picnic/rest area")
        for r, m in enumerate(members, 1):
            m["clusterRank"] = r
        good = [m for m in members if m["rank"] < 4]
        if members[0]["rank"] >= 4 and good:
            raise SystemExit(f"{sid}: a likely-closed or permit stop ranks first")  # gate check
    for sc in site_cands[len(seeds):]:
        sid = site_id_of[sc["id"]]
        marker = clusters[sid][0]
        if marker["id"] != sc["id"] or not rules.pipeline_marker_ok(marker["kind"], marker["label"]):
            raise SystemExit(f"{sid}: marker {marker['id']} is not the site itself or is likely closed/permit-only")

    bm = None
    if black_marble:
        from blackmarble import BlackMarble
        bm = BlackMarble(black_marble)
        for m in merged:
            m["radiance"] = bm.radiance(m["lat"], m["lon"])

    forecast_sites = ordered(build_sites(seeds, site_cands[len(seeds):], site_id_of, places, bm), seeds, counts)
    write_outputs(forecast_sites, merged, clusters, counts, osm_stamp, registry, bm)


def site_name(m: dict, places: list[dict]) -> str:
    """OSM name (or kind) plus where it is relative to the nearest named place."""
    p_lat = np.array([p["lat"] for p in places])
    p_lon = np.array([p["lon"] for p in places])
    (j,), (d,) = geo.nearest(np.array([m["lat"]]), np.array([m["lon"]]), p_lat, p_lon)
    p = places[int(j)]
    base = m["name"] or KIND_LABEL[m["kind"]]
    if p["name"].lower() in base.lower():
        return base
    if d < 1:
        return f"{base}, {p['name']}"
    return f"{base}, {d:.0f} km {geo.compass(geo.bearing_deg(p['lat'], p['lon'], m['lat'], m['lon']))} of {p['name']}"


def build_sites(seeds: list[dict], picks: list[dict], site_id_of: dict, places: list[dict], bm) -> list[dict]:
    import add_mlat  # pipelines/aacgm, reused as is

    dates = sorted(seeds[0]["mlatByDate"])
    year = dt.date.fromisoformat(config.MLAT_CURRENT).year
    out = [dict(s) for s in seeds]  # seed entries verbatim (ids, access, mlat already computed by add_mlat)
    for s in out:
        if s["mlat"] != s["mlatByDate"][config.MLAT_CURRENT]:
            raise SystemExit(f"{s['id']}: seed mlat is not the {config.MLAT_CURRENT} value")
    for m in picks:
        by_date = {d: add_mlat.mlat_for(m["lat"], m["lon"], dt.datetime.fromisoformat(d)) for d in dates}
        out.append(pipeline_site(m, site_id_of[m["id"]], site_name(m, places), by_date,
                                 add_mlat.mlt_offset_for(m["lat"], m["lon"], year)))
    if bm:
        for s in out:
            s["nightRadiance"] = bm.radiance(s["lat"], s["lon"])
    # Check: recomputing one seed through add_mlat must reproduce its stored values.
    s0 = seeds[0]
    if add_mlat.mlat_for(s0["lat"], s0["lon"], dt.datetime.fromisoformat(config.MLAT_CURRENT)) != s0["mlat"]:
        raise SystemExit("add_mlat no longer reproduces the seed mlat")
    return out


def pipeline_site(m: dict, site_id: str, name: str, mlat_by_date: dict, mlt_offset: float | None) -> dict:
    """Forecast-site entry for a pipeline pick. openWaterNorth is always false (horizon 5 degrees): the
    water-to-north score stays on candidates as data but does not set a site's horizon (it agreed with the
    hand-set seed values on only 23 of 31 sites)."""
    url = f"https://www.openstreetmap.org/{m['id']}"
    return {
        "id": site_id, "name": name, "lat": m["lat"], "lon": m["lon"],
        "mlat": mlat_by_date[config.MLAT_CURRENT], "horizonDeg": 5, "openWaterNorth": False, "bortleEst": None,
        "access": {"status": m["label"]["status"], "note": m["label"]["reason"] + ".", "sourceUrl": url, "checkedAt": None,
                   "parking": "mapped" if m["parkingMapped"] else "unknown", "walkInMeters": None, "winterCaveat": True},
        "sourceUrl": url,
        "flags": ["pipeline"] + (["likely-closed"] if m["label"]["likelyClosed"] else []),
        "mlatByDate": mlat_by_date,
        "mltOffsetH": mlt_offset,
    }


def previous_order(seeds: list[dict]) -> list[str]:
    """Site order of the last real build (the placeholder copy of the seeds does not count)."""
    path = SITES_DIR / "forecast-sites.json"
    if path.exists():
        doc = json.loads(path.read_text(encoding="utf-8"))
        if not str(doc.get("siteSetVersion", "")).startswith("seed-copy-temp"):
            return [s["id"] for s in doc["sites"]]
    return [s["id"] for s in seeds]


def ordered(sites: list[dict], seeds: list[dict], counts: dict) -> list[dict]:
    """Catalog order is a contract (the Worker shards by index): seeds first in seed-sites.json order, every
    surviving site keeps its index, new sites fill vacated slots, then append (ids.order_sites)."""
    by_id = {s["id"]: s for s in sites}
    order, shifted, reused = ids.order_sites(previous_order(seeds), [s["id"] for s in sites])
    if order[: len(seeds)] != [s["id"] for s in seeds]:
        raise SystemExit("seed sites are not the first entries in seed order")
    counts["shiftedSites"] = shifted
    counts["reusedSlots"] = reused  # a new id in a dropped site's slot; the dropped id itself is never reused
    if shifted:
        print(f"WARNING: these sites changed index (a slot could not be refilled): {shifted}")
    return [by_id[i] for i in order]


def aacgm_grid(dates: list[str]) -> dict:
    import aacgmv2
    import add_mlat

    lats = list(range(40, 49))
    lons = list(range(-85, -73))
    year = dt.date.fromisoformat(config.MLAT_CURRENT).year
    return {
        "schema": 1,
        "method": f"AACGM-v2 (aacgmv2 {aacgmv2.__version__}) at {add_mlat.ALTITUDE_KM} km via pipelines/aacgm/add_mlat.py; "
                  f"mltOffsetH over night hours (00-12 UTC) of {year}. Rows are lats, columns lons (1 degree).",
        "lats": lats, "lons": lons,
        "mlatByDate": {d: [[add_mlat.mlat_for(la, lo, dt.datetime.fromisoformat(d)) for lo in lons] for la in lats] for d in dates},
        "mltOffsetH": [[add_mlat.mlt_offset_for(la, lo, year) for lo in lons] for la in lats],
    }


def write_outputs(sites: list[dict], merged: list[dict], clusters: dict, counts: dict, osm_stamp: str, registry: dict, bm) -> None:
    osm_date = osm_stamp[:10]
    sources = json.loads((HERE / "sources.json").read_text(encoding="utf-8"))
    src_list = [{"name": k, "title": v["title"], "url": v["url"], "retrievedAt": v["retrievedAt"], "sha256": v["sha256"],
                 "licence": v["licence"], **({"dataTimestamp": osm_stamp} if k == "osm" else {})} for k, v in sorted(sources.items())]
    if bm:
        src_list.append({"name": "black-marble", "title": "NASA Black Marble VNP46A4", "files": bm.files, "licence": "NASA open data"})
    now = dt.datetime.now(dt.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")

    site_hash = hashlib.sha256(dump(sites).encode()).hexdigest()[:8]
    site_doc = {
        "schema": 1, "siteSetVersion": f"sites-{osm_date}-{site_hash}", "generatedAt": now,
        "sources": src_list, "licence": "ODbL 1.0 (derived from OpenStreetMap); OGL - Canada; OGL - Ontario",
        "attribution": [ODBL] + OGL,
        "method": {"region": f"within {config.RADIUS_KM:.0f} km straight line of {config.ORIGIN} (6 h at 75 km/h, detour 1.25)",
                   "minSpacingKm": config.MIN_SPACING_KM, "openWaterNorth": "false for every pipeline site (cautious)",
                   "mlat": json.loads((SITES_DIR / "seed-sites.json").read_text(encoding="utf-8"))["mlatMethod"]},
        "sites": sites,
    }
    write_json(SITES_DIR / "forecast-sites.json", site_doc)
    write_json(SITES_DIR / "site-ids.json", registry)

    tiles: dict[str, list] = {}
    for sid in sorted(clusters):
        for m in clusters[sid]:
            key = f"{int(np.floor(m['lat'] / TILE_DEG) * TILE_DEG)}_{int(np.floor(m['lon'] / TILE_DEG) * TILE_DEG)}"
            c = {"id": m["id"], "name": m["name"], "kind": m["kind"], "lat": m["lat"], "lon": m["lon"],
                 "site": m["site"], "dSite": m["dSite"], "rank": m["clusterRank"], "access": m["label"]["status"],
                 "closed": m["label"]["likelyClosed"], "reason": m["label"]["reason"], "area": m["area"],
                 "waterN": m["waterN"], "src": f"https://www.openstreetmap.org/{m['id']}"}
            if m["seedId"]:
                c["curated"] = True
            if bm:
                c["radiance"] = m["radiance"]
            tiles.setdefault(key, []).append(c)
    for key in tiles:
        tiles[key].sort(key=lambda c: (c["site"], c["rank"]))
    cand_hash = hashlib.sha256(dump(tiles).encode()).hexdigest()[:8]
    version = f"cand-{osm_date}-{cand_hash}"
    TILES_DIR.mkdir(parents=True, exist_ok=True)
    for old in TILES_DIR.glob("*_*.json"):
        if re.fullmatch(r"-?\d+_-?\d+", old.stem) and old.stem not in tiles:
            old.unlink()  # tiles of an earlier build of this same pipeline
    total, total_gz, tile_index = 0, 0, []
    for key in sorted(tiles):
        text = dump({"version": version, "tile": key, "candidates": tiles[key]}) + "\n"
        (TILES_DIR / f"{key}.json").write_text(text, encoding="utf-8", newline="\n")
        b = text.encode("utf-8")
        total += len(b)
        total_gz += len(gzip.compress(b, mtime=0))
        la, lo = map(int, key.split("_"))
        tile_index.append({"tile": key, "file": f"{key}.json", "bbox": [lo, la, lo + TILE_DEG, la + TILE_DEG], "count": len(tiles[key])})
    if total_gz > MAX_GZIP_BYTES:
        raise SystemExit(f"candidate tiles are {total_gz} bytes gzipped (> {MAX_GZIP_BYTES}); not shipping")
    by_label: dict[str, int] = {}
    for v in clusters.values():
        for m in v:
            k = "likely-closed" if m["label"]["likelyClosed"] else m["label"]["status"]
            by_label[k] = by_label.get(k, 0) + 1
    counts["candidates"] = sum(len(v) for v in tiles.values())
    counts["byLabel"] = dict(sorted(by_label.items()))
    index = {
        "schema": 1, "version": version, "siteSetVersion": site_doc["siteSetVersion"], "generatedAt": now, "tileDeg": TILE_DEG,
        "licence": ODBL, "attribution": ["(c) OpenStreetMap contributors"] + OGL,
        "fields": {"id": "OSM object (type/id)", "site": "forecast-site id whose forecast this stop uses", "dSite": "km to that site",
                   "rank": "order inside the site's cluster, 1 = marker", "access": "AccessStatus", "closed": "likely closed at night",
                   "reason": "why this label", "area": "protected area it lies in", "waterN": "water-to-north fraction 0-1",
                   "src": "OpenStreetMap source", "curated": "hand-checked seed site"},
        "darkness": "not yet measured (bortleEst null)" if not bm else "radiance = Black Marble VNP46A4 nW/cm2/sr; no Bortle class",
        "counts": counts, "tiles": tile_index,
        "sites": {sid: {"marker": v[0]["id"], "count": len(v)} for sid, v in sorted(clusters.items())},
    }
    write_json(TILES_DIR / "index.json", index)
    write_json(TILES_DIR / "aacgm-grid.json", aacgm_grid(sorted(sites[0]["mlatByDate"])), indent=None)
    print(json.dumps(counts, indent=1))
    print(f"{len(sites)} forecast sites ({site_doc['siteSetVersion']}); tiles {len(tiles)}: {total} bytes, {total_gz} gzipped")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--black-marble", help="directory of VNP46A4 .h5 tiles (optional; absent = darkness not measured)")
    main(ap.parse_args().black_marble)
