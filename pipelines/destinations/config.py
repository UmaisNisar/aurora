"""Constants shared by the extract and build steps. Each one says where its value comes from."""

# The forecast-site region: within ~6 h of Toronto by the app's own straight-line estimate
# (packages/core/src/geo straightLineDrive: km x M0.straightLine.detour 1.25 / M0.straightLine.kmh 75).
ORIGIN = (43.65, -79.38)  # apps/web/src/prefs/prefs.ts PRESET_CITIES "toronto"
MAX_DRIVE_MIN = 360  # apps/web/src/prefs/prefs.ts DRIVE_PRESETS_MIN maximum
DETOUR = 1.25
KMH = 75
RADIUS_KM = MAX_DRIVE_MIN / 60 * KMH / DETOUR  # 360 km

# A candidate inherits the forecast of its nearest forecast site only within this distance; farther ones are
# dropped (a 30-60 km-away cloud forecast would be presented as if it were for that stop).
CAP_KM = 25.0
FORECAST_SITES = 62  # plan: two shards of 31
MIN_SPACING_KM = 35.0  # pipeline sites keep this far from every other forecast site
# Selection only (never output): a pipeline site is not on an island and not built-up, i.e. at most this many
# mapped parking lots of any access (private and customer lots included) lie within URBAN_RADIUS_KM.
URBAN_RADIUS_KM = 3.0
URBAN_MAX_LOTS = 30
# ...and at least this far from every OSM place=city / place=town node. Darkness is unmeasured and the engine treats
# an unassessed site as Bortle 4, so pipeline picks stay away from settlements (selection only, never output).
MIN_KM_FROM_PLACE = {"city": 25.0, "town": 10.0}
MERGE_RADIUS_M = 150.0  # plan A5

# Raster/extract window: the region plus the candidate cap plus the 5 km rays, rounded out.
BBOX = (40.0, -84.8, 47.6, -74.0)  # (south, west, north, east)
WATER_CELL_DEG = (0.001, 0.0013)  # (lat, lon) ≈ 110 m x 100 m at 44°N

MLAT_CURRENT = "2026-11-30"  # seed-sites.json top-level mlat is the value for this date (checked by build.py)
