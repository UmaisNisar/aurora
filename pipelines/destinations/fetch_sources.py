"""Download the open-data inputs of the destination pipeline into data/raw/ and record each one in sources.json.

Usage (from the repo root):
    pipelines/destinations/.venv/Scripts/python -I pipelines/destinations/fetch_sources.py [name ...]

With no names it fetches every source. The raw files are git-ignored; sources.json (URL, retrieval date,
bytes, sha256, licence) is committed so a build can say exactly which inputs it used.
"""

import datetime as dt
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
RAW = HERE / "data" / "raw"
MANIFEST = HERE / "sources.json"

SOURCES = {
    "osm": {
        "file": "ontario-latest.osm.pbf",
        "url": "https://download.geofabrik.de/north-america/canada/ontario-latest.osm.pbf",
        "title": "OpenStreetMap, Geofabrik Ontario extract",
        "licence": "ODbL 1.0 (c) OpenStreetMap contributors",
    },
    "ontario-parks": {
        "file": "provincial-park-regulated.geojson",
        "url": "https://hub.arcgis.com/api/v3/datasets/c5191fcd8a944eaf91920b4ed914825a_4/downloads/data"
        "?format=geojson&spatialRefId=4326&where=1%3D1",
        "title": "Provincial Park Regulated (Ontario Ministry of Natural Resources, via Ontario GeoHub)",
        "licence": "Open Government Licence - Ontario",
    },
    "cpcad": {
        "file": "ProtectedConservedArea_2025.zip",
        "url": "https://data-donnees.az.ec.gc.ca/api/file?path=%2Fspecies%2Fprotectrestore%2F"
        "canadian-protected-conserved-areas-database%2FDatabases%2FProtectedConservedArea_2025.zip",
        "title": "Canadian Protected and Conserved Areas Database (CPCAD) 2025, Environment and Climate Change Canada",
        "licence": "Open Government Licence - Canada",
    },
    "parks-canada": {
        "file": "parks-canada-places.geojson",
        "url": "https://hub.arcgis.com/api/v3/datasets/0fb235ee5bb34e51a825add061dd1a21_0/downloads/data"
        "?format=geojson&spatialRefId=4326&where=1%3D1",
        "title": "Places administered by Parks Canada",
        "licence": "Open Government Licence - Canada",
    },
}


def download(url: str, dest: Path) -> tuple[int, str, str]:
    """Stream url to dest; return (bytes, sha256, final URL)."""
    req = urllib.request.Request(url, headers={"User-Agent": "aurora-destinations-pipeline/1"})
    h = hashlib.sha256()
    size = 0
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(req, timeout=600) as resp, open(tmp, "wb") as out:
        final = resp.geturl()
        while chunk := resp.read(1 << 20):
            out.write(chunk)
            h.update(chunk)
            size += len(chunk)
    tmp.replace(dest)
    return size, h.hexdigest(), final


def main(names: list[str]) -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8")) if MANIFEST.exists() else {}
    for name in names or list(SOURCES):
        src = SOURCES[name]
        size, sha, final = download(src["url"], RAW / src["file"])
        manifest[name] = {
            **src,
            "resolvedUrl": final.split("?")[0] if "sig=" in final else final,  # never keep a signed download token
            "retrievedAt": dt.datetime.now(dt.UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "bytes": size,
            "sha256": sha,
        }
        print(f"{name}: {size} bytes, sha256 {sha[:12]}...")
    MANIFEST.write_text(json.dumps(dict(sorted(manifest.items())), indent=1) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main(sys.argv[1:])
