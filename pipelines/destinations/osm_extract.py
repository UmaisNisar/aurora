"""Step 1: read the Geofabrik Ontario PBF once and keep what the build needs (into data/raw/work/).

Usage (from the repo root):
    pipelines/destinations/.venv/Scripts/python -I pipelines/destinations/osm_extract.py

Outputs (git-ignored, rebuilt from the PBF):
    candidates.json   candidate stops with the tags the rules read, plus onMajorRoad / onWater
    places.json       named cities, towns, villages and hamlets (naming and the town-distance heuristic)
    polygons.pkl      Ontario boundary, private/military areas, islands, OSM-named parks/conservation areas
    water.npy + water.json   water raster of the BBOX window (1 = water)
"""

import json
import pickle
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import numpy as np  # noqa: E402
import osmium  # noqa: E402
import shapely  # noqa: E402
from rasterio import features  # noqa: E402
from rasterio.transform import from_origin  # noqa: E402

import config  # noqa: E402
import rules  # noqa: E402

PBF = HERE / "data" / "raw" / "ontario-latest.osm.pbf"
WORK = HERE / "data" / "raw" / "work"
KEEP_TAGS = ("name", "operator", "access", "parking", "opening_hours", "amenity", "tourism", "natural", "leisure", "highway", "fee")
MAJOR_ROADS = {"motorway", "trunk", "primary", "secondary", "motorway_link", "trunk_link", "primary_link", "secondary_link"}
ON_WATER_M = 50  # a point this far inside a water polygon is on the water (ice in winter), not on the shore


def in_bbox(lat: float, lon: float, margin: float = 0.0) -> bool:
    s, w, n, e = config.BBOX
    return s - margin <= lat <= n + margin and w - margin <= lon <= e + margin


def keep(tags) -> dict[str, str]:
    return {k: tags[k] for k in KEEP_TAGS if k in tags}


def main() -> None:
    t0 = time.time()
    wkb = osmium.geom.WKBFactory()
    cands: list[dict] = []
    cand_nodes: dict[int, int] = {}
    places: list[dict] = []
    water: list = []
    polys = {"ontario": [], "private": [], "island": [], "osm-protected": []}
    failed_areas = 0
    keys = ("amenity", "tourism", "natural", "leisure", "highway", "place", "landuse", "military", "boundary", "waterway", "access")
    fp = (osmium.FileProcessor(str(PBF))
          .with_locations()
          .with_areas(osmium.filter.KeyFilter("natural", "waterway", "landuse", "leisure", "boundary", "military", "place", "amenity", "access"))
          .with_filter(osmium.filter.KeyFilter(*keys)))
    osm_timestamp = fp.header.get("osmosis_replication_timestamp")
    for o in fp:
        tags = o.tags
        if o.is_node():
            lat, lon = o.location.lat, o.location.lon
            if not in_bbox(lat, lon):
                continue
            if rules.kind_of(tags):
                cand_nodes[o.id] = len(cands)
                cands.append({"osm": f"node/{o.id}", "lat": lat, "lon": lon, "tags": keep(tags)})
            elif tags.get("place") in ("city", "town", "village", "hamlet") and "name" in tags:
                pop = tags.get("population", "")
                places.append({"name": tags["name"], "place": tags["place"], "lat": lat, "lon": lon,
                               "population": int(pop) if pop.isdigit() else None})
        elif o.is_way():
            if tags.get("highway") in MAJOR_ROADS:
                for n in o.nodes:
                    if n.ref in cand_nodes:
                        cands[cand_nodes[n.ref]]["onMajorRoad"] = True
            if rules.kind_of(tags) and not o.is_closed() and len(o.nodes) > 0:
                mid = o.nodes[len(o.nodes) // 2].location
                if mid.valid() and in_bbox(mid.lat, mid.lon):
                    cands.append({"osm": f"way/{o.id}", "lat": mid.lat, "lon": mid.lon, "tags": keep(tags)})
        elif o.is_area():
            key = f"{'way' if o.from_way() else 'relation'}/{o.orig_id()}"
            kind = rules.kind_of(tags)
            natural, landuse = tags.get("natural"), tags.get("landuse")
            is_water = natural == "water" or tags.get("waterway") == "riverbank" or landuse == "reservoir"
            is_admin = tags.get("boundary") == "administrative" and tags.get("admin_level") == "4" and tags.get("name") == "Ontario"
            is_private = (landuse == "military" or "military" in tags
                          or (tags.get("access") in ("private", "no") and not kind
                              and any(k in tags for k in ("landuse", "leisure", "amenity", "tourism"))))
            is_island = tags.get("place") in ("island", "islet")
            name = tags.get("name", "")
            is_protected = ((tags.get("boundary") == "protected_area" or tags.get("leisure") in ("nature_reserve", "park"))
                            and rules.classify_protected(name, "") in (rules.PROVINCIAL_PARK, rules.CONSERVATION_AREA))
            if not (kind or is_water or is_admin or is_private or is_island or is_protected):
                continue
            try:
                geom = shapely.from_wkb(wkb.create_multipolygon(o))
            except RuntimeError:
                failed_areas += 1
                continue
            minx, miny, maxx, maxy = geom.bounds
            s, w, n, e = config.BBOX
            if not is_admin and (maxy < s or miny > n or maxx < w or minx > e):
                continue
            if kind:
                c = geom.centroid
                if not geom.contains(c):
                    c = geom.representative_point()
                cands.append({"osm": key, "lat": c.y, "lon": c.x, "tags": keep(tags), "area": True})
            if is_water:
                water.append(geom)
            if is_admin:
                polys["ontario"].append(geom)
            if is_private:
                polys["private"].append((key, geom))
            if is_island:
                polys["island"].append((key, geom))
            if is_protected:
                polys["osm-protected"].append((key, name, rules.classify_protected(name, ""), geom))
    print(f"read PBF in {time.time() - t0:.0f} s: {len(cands)} candidates, {len(water)} water areas, "
          f"{len(places)} places, {failed_areas} areas failed to assemble")

    WORK.mkdir(parents=True, exist_ok=True)
    s, w, n, e = config.BBOX
    dlat, dlon = config.WATER_CELL_DEG
    shape = (round((n - s) / dlat), round((e - w) / dlon))
    transform = from_origin(w, n, dlon, dlat)
    raster = features.rasterize(((g, 1) for g in water), out_shape=shape, transform=transform, fill=0, dtype="uint8")
    np.save(WORK / "water.npy", raster)
    (WORK / "water.json").write_text(json.dumps({"bbox": config.BBOX, "cellDeg": config.WATER_CELL_DEG, "shape": shape}))
    print(f"water raster {shape}, {raster.mean():.1%} water")

    # On the water (ice in winter): inside a water polygon by more than ON_WATER_M.
    pts = shapely.points([c["lon"] for c in cands], [c["lat"] for c in cands])
    tree = shapely.STRtree(pts)
    for g in water:
        hits = tree.query(g, predicate="contains")
        if len(hits):
            boundary = g.boundary
            for i in hits:
                d_m = shapely.distance(boundary, pts[i]) * 111_000 * 0.75  # degrees → m, conservative (lon degrees are shorter)
                if d_m > ON_WATER_M:
                    cands[i]["onWater"] = True
    cands.sort(key=lambda c: c["osm"])
    (WORK / "candidates.json").write_text(json.dumps({"osmTimestamp": osm_timestamp, "candidates": cands}))
    (WORK / "places.json").write_text(json.dumps(sorted(places, key=lambda p: (p["name"], p["lat"]))))
    with open(WORK / "polygons.pkl", "wb") as f:
        pickle.dump(polys, f)
    print(f"done in {time.time() - t0:.0f} s; on water: {sum(1 for c in cands if c.get('onWater'))}, "
          f"on major roads: {sum(1 for c in cands if c.get('onMajorRoad'))}")


if __name__ == "__main__":
    main()
