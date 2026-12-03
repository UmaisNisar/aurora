"""Write AACGM-v2 magnetic latitude (110 km altitude) and a magnetic-local-time offset into the seed sites file.

Usage (from the repo root, with the venv in pipelines/aacgm/.venv):
    pipelines/aacgm/.venv/Scripts/python -I pipelines/aacgm/add_mlat.py data/sites/seed-sites.json 2024-05-10 2026-11-30

For each site it stores `mlatByDate[YYYY-MM-DD]` for every date given (the coefficients drift
~0.1 deg/year, so each bundle uses the value for its own date) and sets `mlat` to the value for the
last date given. Sites whose computation fails get null, never a guess.

It also stores `mltOffsetH`: the mean of (AACGM-v2 magnetic local time - local apparent solar time) over
the night hours (00-12 UTC) of the 1st and 15th of every month of the last date's year. The engine adds it
to local apparent solar time (packages/core/src/visibility/mlt.ts uses the same equation of time). The
residual is about +/-0.3 h, from the dipole geometry, and it is the same for every site.
"""

import datetime as dt
import json
import math
import sys

import aacgmv2
import numpy as np

ALTITUDE_KM = 110


def mlat_for(lat: float, lon: float, when: dt.datetime) -> float | None:
    mlat, _mlon, _mlt = aacgmv2.get_aacgm_coord(lat, lon, ALTITUDE_KM, when)
    value = float(mlat)
    return None if math.isnan(value) else round(value, 3)


def eot_hours(when: dt.datetime) -> float:
    """Equation of time (apparent minus mean solar time) in hours, Spencer (1971). Mirrored in mlt.ts."""
    g = 2 * math.pi / 365 * (when.timetuple().tm_yday - 1 + (when.hour + when.minute / 60 - 12) / 24)
    minutes = 229.18 * (
        0.000075
        + 0.001868 * math.cos(g)
        - 0.032077 * math.sin(g)
        - 0.014615 * math.cos(2 * g)
        - 0.040849 * math.sin(2 * g)
    )
    return minutes / 60


def aacgm_mlt(lat: float, lon: float, when: dt.datetime) -> float | None:
    _mlat, mlon, _mlt = aacgmv2.get_aacgm_coord(lat, lon, ALTITUDE_KM, when)
    if math.isnan(float(mlon)):
        return None
    return float(np.ravel(aacgmv2.convert_mlt(mlon, when, m2a=False))[0])


def wrap12(hours: float) -> float:
    return ((hours + 12) % 24) - 12


def local_apparent_solar_time(lon: float, when: dt.datetime) -> float:
    return (when.hour + when.minute / 60 + lon / 15 + eot_hours(when)) % 24


def mlt_offset_for(lat: float, lon: float, year: int) -> float | None:
    offsets = []
    for month in range(1, 13):
        for day in (1, 15):
            for hour in range(0, 13):
                when = dt.datetime(year, month, day, hour)
                mlt = aacgm_mlt(lat, lon, when)
                if mlt is None:
                    return None
                offsets.append(wrap12(mlt - local_apparent_solar_time(lon, when)))
    return round(sum(offsets) / len(offsets), 3)


def main(path: str, dates: list[str]) -> None:
    if not dates:
        raise SystemExit("give at least one date (YYYY-MM-DD)")
    with open(path, encoding="utf-8") as f:
        seed = json.load(f)
    year = dt.date.fromisoformat(dates[-1]).year
    for site in seed["sites"]:
        by_date = site.get("mlatByDate", {})
        for d in dates:
            by_date[d] = mlat_for(site["lat"], site["lon"], dt.datetime.fromisoformat(d))
        site["mlatByDate"] = by_date
        site["mlat"] = by_date[dates[-1]]
        site["mltOffsetH"] = mlt_offset_for(site["lat"], site["lon"], year)
    seed["mlatMethod"] = (
        f"AACGM-v2 (aacgmv2 {aacgmv2.__version__}), geodetic to magnetic at {ALTITUDE_KM} km; "
        "mlatByDate keyed by the bundle date; mltOffsetH = mean AACGM MLT minus local apparent solar time, "
        f"night hours (00-12 UTC) of {year}"
    )
    # newline="\n": LF on Windows too (text mode would write CRLF; .gitattributes keeps the repo LF).
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(seed, f, indent=1, ensure_ascii=False)
        f.write("\n")
    print(f"mlat and mltOffsetH written for {len(seed['sites'])} sites and dates {', '.join(dates)}")


def fixture(path: str, out: str) -> None:
    """Reference MLT samples from aacgmv2, for the engine's unit test (packages/core/src/visibility)."""
    with open(path, encoding="utf-8") as f:
        sites = json.load(f)["sites"]
    picks = [sites[0], sites[len(sites) // 2], sites[-1]]
    times = [dt.datetime(2026, m, 10, h) for m in (1, 4, 7, 10, 12) for h in (1, 4, 7, 10)]
    rows = []
    for s in picks:
        for t in times:
            mlt = aacgm_mlt(s["lat"], s["lon"], t)
            if mlt is None:
                raise SystemExit(f"aacgmv2 gave no MLT for {s['id']} at {t.isoformat()}Z; pick another site")
            rows.append({"id": s["id"], "lon": s["lon"], "mltOffsetH": s["mltOffsetH"], "at": t.isoformat() + "Z", "mlt": round(mlt, 4)})
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        json.dump({"source": f"aacgmv2 {aacgmv2.__version__}, {ALTITUDE_KM} km", "samples": rows}, f, indent=1)
        f.write("\n")
    print(f"{len(rows)} MLT samples written to {out}")


if __name__ == "__main__":
    if sys.argv[1] == "--fixture":
        fixture(sys.argv[2], sys.argv[3])
    else:
        main(sys.argv[1], sys.argv[2:])
