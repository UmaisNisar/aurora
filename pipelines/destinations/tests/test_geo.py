import numpy as np
import pytest

import geo


def test_haversine_matches_core():
    # Toronto -> Ottawa; packages/core uses the same radius
    assert geo.haversine_km(43.65, -79.38, 45.42, -75.7) == pytest.approx(352.0, abs=1.0)


def test_rays_cover_320_to_40_degrees():
    assert geo.NORTH_BEARINGS[0] == 320 and geo.NORTH_BEARINGS[-1] == 40 and len(geo.NORTH_BEARINGS) == 17
    lats, lons = geo.ray_samples(45.0, -80.0)
    assert lats.shape == (17, 50)
    far = geo.haversine_km(45.0, -80.0, lats[:, -1], lons[:, -1])
    assert np.all(np.abs(far - 4.95) < 0.02)  # last sample sits 4.95 km out on every ray
    assert np.all(lats > 45.0)  # every ray points north of east-west


def test_water_to_north_all_none_half():
    north_of = lambda line: (lambda la, lo: la > line)  # noqa: E731
    assert geo.water_to_north(45.0, -80.0, north_of(44.0)) == 1.0
    assert geo.water_to_north(45.0, -80.0, north_of(46.0)) == 0.0
    # water from 2.5 km north: the 0° ray is half over water, the slanted rays less
    frac = geo.water_to_north(45.0, -80.0, north_of(45.0 + 2.5 / geo.KM_PER_DEG_LAT))
    assert 0.3 < frac < 0.5


def test_water_to_south_does_not_count():
    assert geo.water_to_north(45.0, -80.0, lambda la, lo: la < 45.0) == 0.0
    assert geo.water_to_north(45.0, -80.0, lambda la, lo: lo > -79.99) < 0.3  # water only to the east


def test_merge_close_prefers_parking_and_respects_radius():
    km = 1 / geo.KM_PER_DEG_LAT
    pts = [
        {"lat": 45.0, "lon": -80.0, "kind": 3},
        {"lat": 45.0 + 0.1 * km, "lon": -80.0, "kind": 0},  # 100 m north: merges, preferred
        {"lat": 45.0 + 0.2 * km, "lon": -80.0, "kind": 2},  # 100 m further: chains in (single linkage)
        {"lat": 45.0 + 0.5 * km, "lon": -80.0, "kind": 1},  # 300 m from the chain end: separate
    ]
    groups = geo.merge_close(pts, 150, lambda p: (p["kind"],))
    assert groups == [[1, 2, 0], [3]]  # preferred member first, then by preference


def test_merge_close_across_longitude_cells():
    # 140 m apart east-west: lon cells are narrower than lat cells in km, so this crosses cells
    dlon = 0.14 / (geo.KM_PER_DEG_LAT * np.cos(np.radians(46)))
    pts = [{"lat": 46.0, "lon": -80.0 + k * dlon} for k in range(3)]
    assert geo.merge_close(pts, 150, lambda p: (0,)) == [[0, 1, 2]]


def test_select_spaced_keeps_spacing_and_order():
    fixed = [(45.0, -80.0)]
    ranked = [(45.1, -80.0), (45.5, -80.0), (45.52, -80.0), (46.0, -80.0), (46.5, -80.0)]
    # 45.1 is 11 km from the fixed point; 45.52 is 2 km from 45.5
    assert geo.select_spaced(fixed, ranked, total=4, min_spacing_km=30) == [1, 3, 4]
    assert geo.select_spaced(fixed, ranked, total=3, min_spacing_km=30) == [1, 3]
    assert geo.select_spaced([], ranked, total=10, min_spacing_km=1) == [0, 1, 2, 3, 4]


def test_nearest():
    idx, d = geo.nearest(np.array([45.0, 46.0]), np.array([-80.0, -80.0]), np.array([45.9, 45.1]), np.array([-80.0, -80.0]))
    assert list(idx) == [1, 0]
    assert d == pytest.approx([11.12, 11.12], abs=0.05)


def test_compass():
    assert geo.compass(geo.bearing_deg(45, -80, 46, -80)) == "N"
    assert geo.compass(geo.bearing_deg(45, -80, 44.9, -80.1)) == "SW"


def test_clear_of_cities_and_towns():
    km = 1 / geo.KM_PER_DEG_LAT
    places = [{"place": "city", "lat": 45.0, "lon": -80.0}, {"place": "town", "lat": 46.0, "lon": -80.0},
              {"place": "village", "lat": 47.0, "lon": -80.0}]
    lats = np.array([45.0 + 24 * km, 45.0 + 26 * km, 46.0 - 9 * km, 46.0 + 11 * km, 47.0])
    lons = np.full(5, -80.0)
    ok = geo.clear_of(lats, lons, places, {"city": 25.0, "town": 10.0})
    # 24 km from the city: no; 26 km: yes; 9 km from the town: no; 11 km: yes; a village does not count
    assert list(ok) == [False, True, False, True, True]


def _stop(name, lat, lon, rank):
    return {"id": name, "lat": lat, "lon": lon, "rank": rank}


def test_settle_moves_to_a_better_label_only_when_spacing_holds():
    km = 1 / geo.KM_PER_DEG_LAT
    seed = _stop("seed", 45.0, -80.0, 1)
    pick = _stop("pick", 45.0 + 40 * km, -80.0, 2)                # 40 km north of the seed, label 2
    close = _stop("close", 45.0 + 30 * km, -80.0, 1)              # better label, but 30 km from the seed
    ok = _stop("ok", 45.0 + 50 * km, -80.0, 1)                    # better label, 50 km from the seed
    key = lambda m: (m["rank"], m["id"])  # noqa: E731
    out = geo.settle_sites([seed, pick], 1, [seed, pick, close, ok], cap_km=25, min_spacing=35, key=key)
    assert [s["id"] for s in out] == ["seed", "ok"]               # "close" is better but would break spacing
    assert geo.min_spacing_km([(s["lat"], s["lon"]) for s in out], movable_from=1) >= 35
    # with nothing better that keeps spacing, the pick stays
    out = geo.settle_sites([seed, pick], 1, [seed, pick, close], cap_km=25, min_spacing=35, key=key)
    assert [s["id"] for s in out] == ["seed", "pick"]


def test_min_spacing_ignores_pairs_among_fixed_points():
    km = 1 / geo.KM_PER_DEG_LAT
    pts = [(45.0, -80.0), (45.0 + 10 * km, -80.0), (45.0 + 60 * km, -80.0)]  # two fixed seeds 10 km apart
    assert abs(geo.min_spacing_km(pts, movable_from=2) - 50) < 0.1
    assert abs(geo.min_spacing_km(pts) - 10) < 0.1
