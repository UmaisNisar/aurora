"""Geometry helpers: distances, the water-to-north rays, merging close points, and greedy site selection.

Pure functions (numpy only) so they can be tested without the OSM data.
"""

import math
from collections.abc import Callable, Sequence

import numpy as np

EARTH_RADIUS_KM = 6371.0088  # same as packages/core/src/geo
KM_PER_DEG_LAT = math.pi * EARTH_RADIUS_KM / 180

# §5.5: rays at bearings 320°–40° every 5°, 5 km long. Samples every 100 m (ray midpoints of 50 steps).
NORTH_BEARINGS = [b % 360 for b in range(320, 405, 5)]
RAY_KM = 5.0
RAY_STEP_KM = 0.1


def haversine_km(lat1, lon1, lat2, lon2):
    """Great-circle distance; works on scalars or numpy arrays (broadcasting)."""
    p1, p2 = np.radians(lat1), np.radians(lat2)
    dlat = p2 - p1
    dlon = np.radians(np.asarray(lon2) - np.asarray(lon1))
    h = np.sin(dlat / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_KM * np.arcsin(np.minimum(1.0, np.sqrt(h)))


def ray_samples(lat: float, lon: float) -> tuple[np.ndarray, np.ndarray]:
    """Sample points along the north rays: arrays of shape (bearings, steps). Local flat-earth offsets (≤ 5 km)."""
    steps = np.arange(RAY_STEP_KM / 2, RAY_KM, RAY_STEP_KM)
    b = np.radians(np.array(NORTH_BEARINGS, dtype=float))[:, None]
    dlat = steps[None, :] * np.cos(b) / KM_PER_DEG_LAT
    dlon = steps[None, :] * np.sin(b) / (KM_PER_DEG_LAT * math.cos(math.radians(lat)))
    return lat + dlat, lon + dlon


def water_to_north(lat: float, lon: float, is_water: Callable[[np.ndarray, np.ndarray], np.ndarray]) -> float:
    """Fraction of the north rays' length over water (0..1), rounded to 2 dp. is_water(lats, lons) -> bool array."""
    lats, lons = ray_samples(lat, lon)
    return round(float(np.mean(is_water(lats, lons))), 2)


def merge_close(points: Sequence[dict], radius_m: float, preference: Callable[[dict], tuple]) -> list[list[int]]:
    """Group points that lie within radius_m of each other (single linkage). Each group lists member indexes,
    its preferred member first (lowest preference key). Groups are ordered by that first member's index."""
    parent = list(range(len(points)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    cell_deg = radius_m / 1000 / KM_PER_DEG_LAT  # a lat cell spans the radius; a lon cell of twice that does below 60°N
    grid: dict[tuple[int, int], list[int]] = {}
    for i, p in enumerate(points):
        cell = (math.floor(p["lat"] / cell_deg), math.floor(p["lon"] / (2 * cell_deg)))
        grid.setdefault(cell, []).append(i)
    for (cy, cx), members in grid.items():
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for j in grid.get((cy + dy, cx + dx), []):
                    for i in members:
                        if i < j and find(i) != find(j):
                            a, b = points[i], points[j]
                            if haversine_km(a["lat"], a["lon"], b["lat"], b["lon"]) * 1000 <= radius_m:
                                parent[find(j)] = find(i)
    groups: dict[int, list[int]] = {}
    for i in range(len(points)):
        groups.setdefault(find(i), []).append(i)
    out = [sorted(g, key=lambda i: (preference(points[i]), i)) for g in groups.values()]
    return sorted(out, key=lambda g: g[0])


def select_spaced(fixed: Sequence[tuple[float, float]], ranked: Sequence[tuple[float, float]], total: int,
                  min_spacing_km: float) -> list[int]:
    """Greedy best-first: walk `ranked` (best first) and keep a point when it is at least min_spacing_km from every
    fixed point and every point kept so far, until fixed + kept reaches `total`. Returns indexes into `ranked`."""
    kept: list[int] = []
    lats = [p[0] for p in fixed]
    lons = [p[1] for p in fixed]
    for i, (lat, lon) in enumerate(ranked):
        if len(lats) >= total:
            break
        if lats and float(np.min(haversine_km(lat, lon, np.array(lats), np.array(lons)))) < min_spacing_km:
            continue
        kept.append(i)
        lats.append(lat)
        lons.append(lon)
    return kept


def nearest(lats: np.ndarray, lons: np.ndarray, site_lats: np.ndarray, site_lons: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Index of the nearest site for each point, and its distance in km (ties go to the lower site index)."""
    d = haversine_km(lats[:, None], lons[:, None], site_lats[None, :], site_lons[None, :])
    idx = np.argmin(d, axis=1)
    return idx, d[np.arange(len(lats)), idx]


def compass(bearing_deg: float) -> str:
    return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][round(bearing_deg / 45) % 8]


def bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Initial bearing from point 1 to point 2."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return math.degrees(math.atan2(y, x)) % 360


def clear_of(lats: np.ndarray, lons: np.ndarray, places: Sequence[dict], min_km: dict[str, float]) -> np.ndarray:
    """True where a point is at least min_km[place kind] from every place node of that kind (e.g. city 25, town 10).
    A selection heuristic only: it never says anything about darkness."""
    ok = np.ones(len(lats), dtype=bool)
    for kind, km in min_km.items():
        ps = [p for p in places if p["place"] == kind]
        if ps:
            _, d = nearest(np.asarray(lats), np.asarray(lons), np.array([p["lat"] for p in ps]), np.array([p["lon"] for p in ps]))
            ok &= d >= km
    return ok


def min_spacing_km(points: Sequence[tuple[float, float]], movable_from: int = 0) -> float:
    """Smallest distance from any point at index >= movable_from to any other point (inf if there is none)."""
    best = math.inf
    for i in range(movable_from, len(points)):
        for j in range(len(points)):
            if i != j:
                best = min(best, float(haversine_km(points[i][0], points[i][1], points[j][0], points[j][1])))
    return best


def settle_sites(sites: list[dict], fixed: int, stops: Sequence[dict], cap_km: float, min_spacing: float,
                 key: Callable[[dict], tuple], rounds: int = 20) -> list[dict]:
    """Move each site from index `fixed` on to the best stop (lowest key) of its own cluster (stops nearest to it,
    within cap_km) whose key[0] (the label) is better than its own, but only to a stop that stays min_spacing km from
    every other site, so the spacing kept by select_spaced still holds afterwards. Repeats until nothing moves.
    Returns the new site list; raises if it does not settle."""
    sites = list(sites)
    lats = np.array([m["lat"] for m in stops])
    lons = np.array([m["lon"] for m in stops])
    for _ in range(rounds):
        near, dist = nearest(lats, lons, np.array([s["lat"] for s in sites]), np.array([s["lon"] for s in sites]))
        moved = False
        for k in range(fixed, len(sites)):
            others = [s for i, s in enumerate(sites) if i != k]
            o_lat = np.array([s["lat"] for s in others])
            o_lon = np.array([s["lon"] for s in others])
            members = sorted((m for m, j, d in zip(stops, near, dist) if j == k and d <= cap_km), key=key)
            for m in members:
                if key(m)[0] >= key(sites[k])[0]:
                    break
                if float(np.min(haversine_km(m["lat"], m["lon"], o_lat, o_lon))) >= min_spacing:
                    sites[k] = m
                    moved = True
                    break
        if not moved:
            return sites
    raise RuntimeError(f"sites did not settle in {rounds} rounds")
