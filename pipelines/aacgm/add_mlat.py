"""Write AACGM-v2 magnetic latitude (110 km altitude) into the seed sites file.

Usage (from the repo root, with the venv in pipelines/aacgm/.venv):
    pipelines/aacgm/.venv/Scripts/python -I pipelines/aacgm/add_mlat.py data/sites/seed-sites.json 2024-05-10 2026-11-30

For each site it stores `mlatByDate[YYYY-MM-DD]` for every date given (the coefficients drift
~0.1 deg/year, so each bundle uses the value for its own date) and sets `mlat` to the value for the
last date given. Sites whose computation fails get null, never a guess.
"""

import datetime as dt
import json
import math
import sys

import aacgmv2

ALTITUDE_KM = 110


def mlat_for(lat: float, lon: float, when: dt.datetime) -> float | None:
    mlat, _mlon, _mlt = aacgmv2.get_aacgm_coord(lat, lon, ALTITUDE_KM, when)
    value = float(mlat)
    return None if math.isnan(value) else round(value, 3)


def main(path: str, dates: list[str]) -> None:
    if not dates:
        raise SystemExit("give at least one date (YYYY-MM-DD)")
    with open(path, encoding="utf-8") as f:
        seed = json.load(f)
    for site in seed["sites"]:
        by_date = site.get("mlatByDate", {})
        for d in dates:
            by_date[d] = mlat_for(site["lat"], site["lon"], dt.datetime.fromisoformat(d))
        site["mlatByDate"] = by_date
        site["mlat"] = by_date[dates[-1]]
    seed["mlatMethod"] = (
        f"AACGM-v2 (aacgmv2 {aacgmv2.__version__}), geodetic to magnetic at {ALTITUDE_KM} km; "
        "mlatByDate keyed by the bundle date"
    )
    # newline="\n": LF on Windows too (text mode would write CRLF; .gitattributes keeps the repo LF).
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(seed, f, indent=1, ensure_ascii=False)
        f.write("\n")
    print(f"mlat written for {len(seed['sites'])} sites and dates {', '.join(dates)}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])
